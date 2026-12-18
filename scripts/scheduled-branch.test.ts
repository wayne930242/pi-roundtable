import {
	afterAll,
	beforeAll,
	expect,
	setSystemTime,
	spyOn,
	test,
} from "bun:test";
import type {
	ArchivedHistoryView,
	TaskDetailView,
	TasksView,
} from "../packages/web/src/api-types.ts";
import { until } from "../packages/web/src/testing/app-fixture.ts";
import { rest } from "../packages/web/src/testing/e-host.ts";
import { bootHandoff } from "../packages/web/src/testing/work-handoff-host.ts";
import { agentRoomKey } from "../src/core/agents/team-keys.ts";
import { Scheduler } from "../src/core/modules/schedules/scheduler.ts";
import { describeDb } from "../src/core/testing/database.ts";

function must<T>(value: T | undefined) {
	if (!value) throw Error("missing fixture");
	return value;
}
const document = "Only the confirmed branch brief";
const due = {
	kind: "every",
	startDate: "2099-01-02",
	time: "12:00",
	everyDays: 1,
} as const;

describeDb("scheduled branch after archived helper removal", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	let clock: Scheduler;
	let root: string,
		taskId: string,
		id: string,
		conversation: string,
		generation: string,
		room: string,
		sourceURL: string;
	let prepared: string, draft: string;
	const http = (path: string, body?: unknown, who = "owner") =>
		rest(app, path, {
			who,
			headers: { "x-task-principal": encodeURIComponent(app.principal(who)) },
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	async function ok<T>(res: Response): Promise<T> {
		expect(res.status).toBe(200);
		const text = await res.text();
		for (const token of [room, generation, "private parent"])
			expect(text).not.toContain(token);
		return JSON.parse(text);
	}
	async function schedule(task: TaskDetailView) {
		const request = must(
			await app.book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			}),
		);
		await app.book.confirmStanding?.({
			id: request.id,
			version: request.version,
			taskId: task.id,
			taskVersion: task.version,
			source: null,
			document,
			assignee: "scout",
			schedules: [due],
		});
		return request.id;
	}
	async function tick() {
		setSystemTime(new Date("2099-01-02T12:00Z"));
		try {
			await clock.tick();
			await clock.idle();
		} finally {
			setSystemTime();
		}
	}
	beforeAll(async () => {
		const start = spyOn(Scheduler.prototype, "start").mockImplementation(
			function (this: Scheduler) {
				clock = this;
			},
		);
		try {
			app = await bootHandoff({ campaigns: true });
		} finally {
			start.mockRestore();
		}
		await app.team.createAgent(app.speaker, {
			name: "parent",
			displayName: "Parent",
			prompt: "Prepare a helper.",
			task: "make-reader",
		});
		await until(async () =>
			app.team.finishedHelpers(["parent"]).find((a) => a.name === "reader"),
		);
		room = agentRoomKey(app.surface, "reader");
		await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "private parent",
			principalId: app.owner,
		});
		await app.team.archiveHelpers(["reader"], "Owner");
		const archive = (await (
			await http("archive/history")
		).json()) as ArchivedHistoryView;
		const entry = must(archive.entries.find((e) => e.room === room));
		generation = entry.generation;
		const source = {
			kind: "archive",
			room,
			generation,
			segment: entry.segment,
		};
		sourceURL = `archive/history/${encodeURIComponent(room)}?generation=${generation}&segment=${entry.segment}`;
		expect(await (await http(sourceURL)).text()).toContain("private parent");
		const branch = async () => {
			const res = await http("tasks", {
				title: "linked branch",
				assignee: "scout",
				description: "draft",
				work: { source },
			});
			expect(res.status).toBe(200);
			return (await res.json()) as TaskDetailView;
		};
		draft = (await branch()).id;
		const interrupted = await branch();
		prepared = interrupted.id;
		await schedule(interrupted);
		const open = must(app.team.taskConversation);
		const submit = must(open.withSubmission);
		const before = app.turns.length;
		open.withSubmission = (speaker, manager, request, send) => {
			const startRun = must(manager.startRun);
			manager.startRun = async (key) => {
				const lease = await startRun(key);
				await app.book.changeStandingSchedule?.(prepared, 0, "pause");
				return lease;
			};
			return submit(speaker, manager, request, send);
		};
		try {
			await tick();
		} finally {
			open.withSubmission = submit;
		}
		const link = must((await app.book.get(prepared))?.sessions[0]);
		expect(await app.book.campaign?.(link.conversationId)).toBeUndefined();
		expect(app.turns).toHaveLength(before);
		const task = await branch();
		taskId = task.id;
		root = `tasks/${taskId}`;
		id = await schedule(task);
		await tick();
		expect(app.turns).toHaveLength(before + 1);
		const live = must(await app.book.get(task.id));
		conversation = must(live.sessions[0]).conversationId;
		expect(live.work?.initial).toBeUndefined();
		expect(await app.book.campaign?.(conversation)).toMatchObject({
			brief: { description: document },
		});
		await app.book.change(live, {
			kind: "edit",
			title: "linked branch",
			description: "changed manual brief",
		});
		expect((await http(`${root}/campaigns`)).status).toBe(200);
		expect(
			(await rest(app, "agents/reader", { who: "owner", method: "DELETE" }))
				.status,
		).toBe(200);
	}, 30000);
	afterAll(async () => app?.stop());
	test("removed source, another owner and both undispatched branches remain denied", async () => {
		for (const res of [
			await http(sourceURL),
			await http(root, undefined, "other"),
			await http(`${root}/campaigns`, undefined, "other"),
		])
			expect([403, 404]).toContain(res.status);
		const count = app.turns.length;
		for (const key of [prepared, draft]) {
			for (const suffix of ["", "/campaigns", "/standing"])
				expect([403, 404]).toContain(
					(await http(`tasks/${key}${suffix}`)).status,
				);
			const task = must(await app.book.get(key));
			expect([403, 404]).toContain(
				(
					await http(`tasks/${key}/start`, {
						version: task.version,
						assignmentVersion: task.assignmentVersion,
						requestId: crypto.randomUUID(),
					})
				).status,
			);
		}
		expect(app.turns).toHaveLength(count);
	});
	test("only the admitted branch remains on the board without its source", async () => {
		for (const suffix of ["", "&limit=10"]) {
			const board = await ok<TasksView>(
				await http(`tasks?query=linked%20branch${suffix}`),
			);
			expect(board.tasks.map((t) => `tasks/${t.id}`)).toEqual([root]);
			expect(board.tasks[0]?.work).toEqual({});
		}
	});
	test("owner can retrieve that exact scheduled result", async () => {
		expect(await ok(await http(`${root}/campaigns`))).toMatchObject({
			campaigns: [{ conversationId: conversation }],
		});
		expect(
			await ok(await http(`${root}/campaigns/${conversation}`)),
		).toMatchObject({ brief: { description: document } });
	});
	test("owner can pause and remove without a new dispatch", async () => {
		const count = app.turns.length;
		for (const action of ["pause", "remove"]) {
			const task = must(await app.book.get(taskId));
			await ok(await http(`${root}/standing`));
			await ok(
				await http(`${root}/standing/schedules/0/${action}`, {
					id,
					taskVersion: task.version,
				}),
			);
			if (action === "pause")
				expect((await app.book.standingSchedules?.(taskId))?.[0]?.paused).toBe(
					true,
				);
		}
		expect(await app.book.standingSchedules?.(taskId)).toEqual([]);
		expect(app.turns).toHaveLength(count);
	});
	test("scheduled outing does not consume or bypass first manual confirmation", async () => {
		const task = await ok<TaskDetailView>(await http(root));
		expect(task.work).toEqual({});
		expect(task.standingReview).toBeString();
		const input = () => ({
			requestId: crypto.randomUUID(),
			version: task.version,
			assignmentVersion: task.assignmentVersion,
		});
		const count = app.turns.length;
		expect((await http(`${root}/start`, input())).status).toBe(409);
		expect(app.turns).toHaveLength(count);
		await ok(
			await http(`${root}/start`, {
				...input(),
				confirmStandingOnce: task.standingReview,
			}),
		);
		expect(app.turns).toHaveLength(count + 1);
		expect(app.turns.at(-1)?.text).toEndWith("changed manual brief");
	});
});
