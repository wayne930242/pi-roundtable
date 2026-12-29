import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { agentRoomKey, isLedgerTool, type TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	StandingRequestsView,
	StandingRequestView,
	TasksView,
} from "../api-types.ts";
import { Client, ofType, rest } from "../testing/e-host.ts";
import { actions, bootHandoff } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
const tool = "task_standing_review";
const proposal = {
	reason: "repeated",
	suggestedSchedule: "Tuesday",
	futureWork: "verify",
};
const draft = {
	duplicateCheck: "Earlier audit is complete. Do not merge.",
	document: "Check each issue. Never send.",
};
const inbox = (taskId: string) => `tasks/${taskId}/standing/requests`;
const key = () => ({ requestId: crypto.randomUUID() });
function save(task: TaskSummary, id: string) {
	return {
		action: "review",
		taskId: task.id,
		taskVersion: task.version,
		id,
		version: 1,
		...draft,
	};
}

describeDb("standing review through the coordinator room and owner API", () => {
	let app: App;
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
	}, 30000);
	afterAll(async () => app?.stop());
	afterEach(() => {
		delete app.controls.during;
	});
	function http(path: string, body?: unknown, who = "owner") {
		return rest(app, path, {
			who,
			headers: { "x-task-principal": encodeURIComponent(app.principal(who)) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	}
	async function read<T = StandingRequestView>(
		path: string,
		body?: unknown,
	): Promise<T> {
		const response = await http(path, body);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("no-store");
		return JSON.parse(await response.text());
	}
	async function room(who = "owner", name = "guide") {
		const tab = await Client.open(app, who);
		if (!tab) throw new Error("socket refused");
		try {
			await tab.take(ofType("ready"));
			const room = agentRoomKey(app.surface, name);
			const before = app.turns.length;
			tab.send({
				type: "send",
				id: crypto.randomUUID(),
				room,
				text: "review the request",
			});
			await tab.take(
				(frame) => frame.type === "message" && frame.message.text === "done",
			);
			expect(app.turns).toHaveLength(before + 1);
			const turn = app.turns[before];
			if (!turn?.byMessage || turn.agent?.name !== name)
				throw new Error("not a direct turn");
			return actions(app.host, turn, "tool:task_");
		} finally {
			tab.close();
		}
	}
	async function marker(id: string, pending: boolean, drafted = false) {
		const detail = await read<unknown>(`tasks/${id}`);
		const boards = await Promise.all([
			read<TasksView>("tasks"),
			read<TasksView>(`tasks?limit=10`),
		]);
		for (const row of [
			detail,
			...boards.map((b) => b.tasks.find((t) => t.id === id)),
		]) {
			expect(row).toBeDefined();
			if (pending) expect(row).toHaveProperty("standingPending", true);
			else expect(row).not.toHaveProperty("standingPending");
			if (drafted) expect(row).toHaveProperty("standingDecision", true);
			else expect(row).not.toHaveProperty("standingDecision");
			expect(JSON.stringify(row)).not.toContain(draft.duplicateCheck);
		}
	}
	test("pending is an owner projection, not a task revision; refusal and cancellation clear only their request", async () => {
		const task = await app.book.create({ title: "marker" });
		await marker(task.id, false);
		const path = inbox(task.id);
		for (const decision of ["refuse", "cancel"]) {
			const request = await read(path, key());
			expect(request).not.toHaveProperty("review");
			await marker(task.id, true);
			const resolved = await read(`${path}/${request.id}/${decision}`, {
				version: 1,
			});
			expect(resolved.version).toBe(2);
			await marker(task.id, false);
		}
		expect(await app.book.get(task.id)).toEqual(task);
	});
	test("a real coordinator finds similar work and records a separate draft; only the owner's edited version takes effect", async () => {
		const past = await app.book.create({ title: "Earlier audit" });
		await app.book.change(past, { kind: "complete" });
		const task = await app.book.change(
			await app.book.create({ title: "New audit", assignee: "scout" }),
			{ kind: "newSession" },
		);
		const conversationId = task.sessions[0]?.conversationId;
		if (!conversationId || !app.team.taskConversation)
			throw new Error("no session");
		let receipt: unknown;
		app.controls.during = async (turn) => {
			const tools = await actions(app.host, turn, "tool:");
			expect(tools.has(tool)).toBe(false);
			const result = await tools
				.get("rt")
				?.execute("propose", { action: "proposeStanding", ...proposal });
			receipt = JSON.parse(result?.content[0]?.text ?? "null");
			const { agent, channel, speaker } = turn;
			const worker = app.ledger.forTurn({ agent, channel, speaker });
			expect(await worker.get(task.id)).not.toHaveProperty("standingPending");
		};
		const session = await app.team.taskConversation(
			app.speaker,
			app.book,
			conversationId,
		);
		expect(await session.run("propose")).toMatchObject({ ok: true });
		delete app.controls.during;
		const path = inbox(task.id);
		const [pending] = (await read<StandingRequestsView>(path)).requests;
		if (pending?.status !== "pending" || pending.agent !== "scout")
			throw new Error("no worker proposal");
		const { id } = pending;
		expect(receipt).toEqual({ id, taskId: task.id, conversationId });
		const tools = await room();
		const search = tools.get("task_search");
		if (!search) throw new Error("missing task search");
		const filters = { query: "audit", limit: 1 };
		const first = await search.execute("find", filters);
		const page = JSON.parse(first.content[0]?.text ?? "null");
		expect(page).toMatchObject({ tasks: [{ id: task.id }], more: true });
		expect(page.cursor).toBeString();
		const last = await search.execute("next", {
			...filters,
			cursor: page.cursor,
		});
		expect(JSON.parse(last.content[0]?.text ?? "null")).toMatchObject({
			tasks: [{ id: past.id, title: past.title, status: "completed" }],
			more: false,
		});
		const review = tools.get(tool);
		expect(review).toBeDefined();
		if (!review) throw new Error("no review tool");
		expect(isLedgerTool(tool)).toBe(true);
		const list = await review.execute("inbox", {
			action: "list",
			taskId: task.id,
		});
		expect(JSON.parse(list.content[0]?.text ?? "null")).toEqual({
			requests: [pending],
			more: false,
		});
		const before = app.turns.length;
		const input = save(task, id);
		const results = await Promise.all([
			review.execute("first", input),
			review.execute("retry", input),
		]);
		const exact = `${path}/${id}`;
		const reviewed = await read(exact);
		expect(reviewed).toEqual({
			...pending,
			...proposal,
			agent: "scout",
			version: 2,
			review: { agent: "guide", taskVersion: task.version, ...draft },
		});
		for (const result of results) {
			expect(result).toMatchObject({ details: { privateTo: app.owner } });
			expect(JSON.parse(result.content[0]?.text ?? "null")).toEqual(reviewed);
		}
		expect(await read<StandingRequestsView>(path)).toEqual({
			requests: [reviewed],
			more: false,
		});
		await marker(task.id, true, true);
		expect(await app.book.standingSchedules?.(task.id)).toEqual([]);
		expect(await app.book.get(task.id)).toEqual({
			...task,
			standingPending: true,
			standingDecision: true,
			// What the coordinator found stands on the card too.
			check: expect.objectContaining({ state: "reviewed", fresh: false }),
		});
		const confirm = {
			version: 2,
			taskVersion: task.version,
			source: conversationId,
			document: "Owner edit",
			assignee: "scout",
			schedules: [{ kind: "once", date: "2099-03-01", time: "10:00" }],
		};
		for (const action of ["refuse", "cancel", "confirm"]) {
			expect(
				(
					await http(`${exact}/${action}`, {
						...(action === "confirm" && confirm),
						version: 1,
					})
				).status,
			).toBe(409);
		}
		const confirmed = await read(`${exact}/confirm`, confirm);
		expect(confirmed).toMatchObject({
			...reviewed,
			status: "confirmed",
			version: 3,
			decidedAt: expect.any(String),
		});
		expect(await read(`${exact}/confirm`, confirm)).toEqual(confirmed);
		expect(
			(await http(`${exact}/confirm`, { ...confirm, version: 1 })).status,
		).toBe(409);
		await marker(task.id, false);
		expect(await app.book.get(task.id)).toMatchObject({
			standing: true,
			description: confirm.document,
		});
		expect(await app.book.standingSchedules?.(task.id)).toHaveLength(1);
		expect(app.turns).toHaveLength(before);
	});
	test("other owners, workers, forged author fields, stale task revisions and owner HTTP cannot supply a review", async () => {
		const task = await app.book.create();
		const path = inbox(task.id);
		const request = key();
		const pending = await read(path, request);
		const exact = `${path}/${pending.id}`;
		const input = save(task, pending.id);
		expect((await room("owner", "scout")).has(tool)).toBe(false);
		const other = (await room("other")).get(tool);
		const review = (await room()).get(tool);
		expect(review).toBeDefined();
		if (!review || !other) throw new Error("no coordinator tool");
		expect(await other.execute("foreign", input)).toMatchObject({
			isError: true,
		});
		for (const fields of [
			{ agent: "guide" },
			{ owner: app.owner },
			{ document: " " },
			{ duplicateCheck: "" },
			{ taskVersion: 2 },
			{ version: 2 },
			{ taskId: crypto.randomUUID() },
		]) {
			expect(
				await review.execute("invalid", { ...input, ...fields }),
			).toMatchObject({ isError: true });
		}
		expect((await http(path, { ...request, review: draft })).status).toBe(400);
		expect((await http(`${exact}/review`, draft)).status).not.toBe(200);
		expect(await read(exact)).toEqual(pending);
		await review.execute("save", input);
		const reviewed = await read(path, request);
		expect(reviewed).toMatchObject({
			agent: null,
			version: 2,
			review: { ...draft, agent: "guide" },
		});
		for (const version of [1, 2])
			expect(
				await review.execute("replace", {
					...input,
					version,
					document: "rewrite",
				}),
			).toMatchObject({ isError: true });
		expect(await read(exact)).toEqual(reviewed);
		expect(await (await http(exact, undefined, "other")).text()).not.toContain(
			draft.document,
		);
		const decision = `${exact}/cancel`;
		const cancelled = await read(decision, { version: 2 });
		expect(cancelled).toMatchObject({ status: "cancelled", version: 3 });
		expect(await read(decision, { version: 2 })).toEqual(cancelled);
		expect((await http(decision, { version: 1 })).status).toBe(409);
		expect(await review.execute("late", input)).toMatchObject({
			isError: true,
		});
		expect(await read(exact)).toEqual(cancelled);
	});
});
