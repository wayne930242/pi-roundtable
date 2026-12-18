import { afterAll, beforeAll, expect, test } from "bun:test";
import { agentRoomKey, type TaskLedgerView } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
const owner = { kind: "owner" };
const guide = { kind: "coordinator", agent: "guide" };
const input = { title: "check table", assignee: "scout" };
const pin = (principal: string) => ({
	"x-task-principal": encodeURIComponent(principal),
});

async function outing(app: App, assignee = "scout") {
	const task = await app.book.change(await app.book.create({ assignee }), {
		kind: "newSession",
	});
	const conversationId = task.sessions.at(-1)?.conversationId;
	if (!conversationId || !app.team.taskConversation)
		throw new Error("no campaign");
	const session = await app.team.taskConversation(
		app.speaker,
		app.book,
		conversationId,
	);
	async function run(work: (book: TaskLedgerView) => Promise<void>) {
		let executed = false;
		app.controls.during = async ({ speaker, agent, channel }) => {
			await work(app.ledger.forTurn({ speaker, agent, channel }));
			executed = true;
		};
		try {
			expect((await session.run("private opening")).ok).toBe(true);
			expect(executed).toBe(true);
		} finally {
			delete app.controls.during;
		}
	}
	await run(async () => {});
	const home = agentRoomKey(app.surface, "guide");
	const coordinator = app.ledger.forTurn({
		speaker: app.speaker,
		channel: home,
		agent: { name: "guide", home, session: home },
	});
	const root = `tasks/${task.id}`;
	return {
		task,
		coordinator,
		conversationId,
		run,
		board: `${root}/campaigns/${conversationId}/todos`,
		standing: `${root}/todos`,
		completed: `${root}/completed-todos`,
	};
}

describeDb("owner todo attribution", () => {
	let app: App;
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
	}, 30000);
	afterAll(async () => app?.stop());
	function http(path: string, body?: unknown, who = "owner") {
		return rest(app, path, {
			who,
			headers: pin(app.principal(who)),
			...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
		});
	}
	async function read(path: string, body?: unknown) {
		const response = await http(path, body);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("no-store");
		const text = await response.text();
		expect(text).not.toContain(app.owner);
		expect(text).not.toMatch(
			/principal|generation|speaker|identity|provider|subject|boundary|private opening/i,
		);
		return JSON.parse(text);
	}
	async function denied(path: string, body?: unknown, who?: string) {
		const response = await http(path, body, who);
		expect([400, 401, 403, 404]).toContain(response.status);
		expect(await response.text()).not.toMatch(
			/createdBy|assignments|scout|guide|assignee|cursor/i,
		);
	}

	test("owner and coordinator registration and reassignment are real events, not comments or starts", async () => {
		const { board, conversationId, coordinator, completed } = await outing(app);
		const turns = app.turns.length;
		await denied(board, { ...input, createdBy: guide });
		const mine = await read(board, input);
		expect(mine.createdBy).toEqual(owner);
		const created = await coordinator.createTodo?.({
			...input,
			conversationId,
		});
		if (!created) throw new Error("no receipt");
		const path = `${board}/${created.id}`;
		const log = `${path}/assignments`;
		expect(await read(path)).toMatchObject({
			createdBy: guide,
			threadId: null,
			commentCount: 0,
		});
		expect(
			(await read(board)).todos.map(
				(row: { createdBy: unknown }) => row.createdBy,
			),
		).toEqual([guide, owner]);
		const initial = {
			actor: guide,
			assignmentVersion: 1,
			previousAssignee: null,
			assignee: "scout",
			at: created.createdAt.toISOString(),
		};
		expect(await read(log)).toEqual({ assignments: [initial], more: false });
		const progress = await app.book.reportTodo?.(created, {
			status: "working",
			text: "1/2",
		});
		if (!progress) throw new Error("no progress");
		const change = { version: progress.version, assignee: "old" };
		await denied(`${path}/assign`, { ...change, actor: guide });
		const responses = await Promise.all([
			http(`${path}/assign`, change),
			http(`${path}/assign`, change),
		]);
		expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
		const assigned = await read(path);
		expect(assigned).toMatchObject({
			createdBy: guide,
			assignmentVersion: 3,
			commentCount: 0,
			threadId: null,
		});
		const page = await read(`${log}?limit=1`);
		expect(page).toEqual({
			assignments: [
				{
					actor: owner,
					assignmentVersion: 3,
					previousAssignee: "scout",
					assignee: "old",
					at: expect.any(String),
				},
			],
			more: true,
			cursor: expect.any(String),
		});
		const tail = `?cursor=${encodeURIComponent(page.cursor)}`;
		for (const url of [
			`${board}/${mine.id}/assignments${tail}`,
			`${path}/discussion${tail}`,
			`${completed}/${created.id}/assignments`,
			`${log}?limit=101`,
			`${log}?history=1`,
			`${log}?query=x`,
		])
			await denied(url);
		await denied(log, {});
		for (const who of ["other", "admin"])
			await denied(log + tail, undefined, who);
		const back = await coordinator.assignTodo?.(assigned, "scout");
		if (!back) throw new Error("no reassignment");
		expect(await read(log + tail)).toEqual({
			assignments: [initial],
			more: false,
		});
		expect((await read(log)).assignments).toEqual([
			{
				actor: guide,
				assignmentVersion: 4,
				previousAssignee: "old",
				assignee: "scout",
				at: expect.any(String),
			},
			...page.assignments,
			initial,
		]);
		expect(await read(`${path}/discussion`)).toEqual({
			threadId: null,
			comments: [],
			more: false,
		});
		expect(app.turns.length).toBe(turns);
	});

	test("an old host cannot pass off missing assignment support as an empty page", async () => {
		const { board } = await outing(app);
		const { id } = await read(board, input);
		const path = `${board}/${id}`;
		const original = app.ledger.forOwner;
		try {
			app.ledger.forOwner = (speaker) => {
				const book = original(speaker);
				const bind = book.ownerTodos;
				if (!bind) throw new Error("no owner board");
				book.ownerTodos = (guard) => {
					const scoped = bind(guard);
					delete scoped.assignments;
					return scoped;
				};
				return book;
			};
			expect((await http(`${path}/assignments`)).status).toBe(404);
			expect((await read(path)).id).toBe(id);
		} finally {
			app.ledger.forOwner = original;
		}
	});

	test("a delegated coordinator is a worker; transfer and completion retain attribution without expanding worker reads", async () => {
		const { task, run, board, standing, completed, conversationId } =
			await outing(app, "guide");
		let id = "";
		await run(async (worker) => {
			const own = await worker.createTodo?.({
				...input,
				assignee: "guide",
				conversationId,
			});
			if (!own) throw new Error("no self-registration");
			id = own.id;
			expect(worker.ownerTodos).toBeUndefined();
			expect(worker.ownerCompletedTodos).toBeUndefined();
			expect(
				JSON.stringify([
					own,
					await worker.todo?.(id),
					await worker.listTodosPage?.({ conversationId, limit: 1 }),
				]),
			).not.toMatch(/createdBy|assignments/);
		});
		const path = `${board}/${id}`;
		const actor = { kind: "worker", agent: "guide" };
		expect((await read(path)).createdBy).toEqual(actor);
		const note = await read(`${path}/discussion`, {
			assignmentVersion: 1,
			text: "real note",
		});
		const assigned = await read(`${path}/assign`, {
			version: 1,
			assignee: "scout",
		});
		const before = await read(`${path}/assignments`);
		expect(before.assignments).toMatchObject([{ actor: owner }, { actor }]);
		const request = await app.book.requestStanding?.({
			taskId: task.id,
			requestId: crypto.randomUUID(),
			conversationId,
		});
		if (!request || !app.book.confirmStanding) throw new Error("no request");
		await app.book.confirmStanding({
			id: request.id,
			version: request.version,
			taskId: task.id,
			taskVersion: task.version,
			source: conversationId,
			document: "continue",
			assignee: "guide",
			schedules: [{ kind: "once", date: "2099-01-02", time: "15:30" }],
		});
		expect(await read(`${standing}/${id}/assignments`)).toEqual(before);
		app.controls.during = async ({ speaker, agent, channel }) => {
			const worker = app.ledger.forTurn({ speaker, agent, channel });
			const saved = await worker.completeTodo?.(assigned, "checked");
			expect(saved).not.toHaveProperty("createdBy");
			expect(await worker.completeTodo?.(assigned, "checked")).toEqual(saved);
		};
		try {
			expect(await app.book.startTodo?.(assigned, crypto.randomUUID())).toBe(
				"answered",
			);
		} finally {
			delete app.controls.during;
		}
		const exact = `${completed}/${id}`;
		const receipt = await read(exact);
		expect(receipt).toMatchObject({
			createdBy: actor,
			completedBy: "scout",
			commentCount: 1,
			threadId: note.threadId,
		});
		expect((await read(completed)).todos).toEqual([receipt]);
		expect(await read(`${exact}/discussion`)).toEqual({
			threadId: note.threadId,
			comments: [note],
			more: false,
		});
		expect(await read(`${exact}/assignments`)).toEqual(before);
		const first = await read(`${exact}/assignments?limit=1`);
		const tail = `?cursor=${encodeURIComponent(first.cursor)}`;
		expect((await read(`${exact}/assignments${tail}`)).assignments).toEqual(
			before.assignments.slice(1),
		);
		await denied(`${standing}/${id}/assignments${tail}`);
		await denied(`${exact}/discussion${tail}`);
	});
});
