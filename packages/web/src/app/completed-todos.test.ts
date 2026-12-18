import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskLedger, TaskLedgerView, TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	TaskCompletedTodosView,
	TaskCompletedTodoView,
	TasksView,
	TaskTodoDiscussionView,
} from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff, bootLogin } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
const pin = (principal: string) => ({
	"x-task-principal": encodeURIComponent(principal),
});
const next = (cursor?: string) => `cursor=${encodeURIComponent(cursor ?? "")}`;

async function outing(app: App, prior?: TaskSummary) {
	const task = await app.book.change(
		prior ??
			(await app.book.create({ assignee: "scout", title: "private task" })),
		{ kind: "newSession" },
	);
	const id = task.sessions.at(-1)?.conversationId;
	if (!id || !app.team.taskConversation) throw new Error("missing session");
	const session = await app.team.taskConversation(app.speaker, app.book, id);
	async function run(work: (worker: TaskLedgerView) => Promise<void>) {
		let executed = false;
		app.controls.during = async ({ agent, speaker, channel }) => {
			await work(app.ledger.forTurn({ agent, speaker, channel }));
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
	const add = async (title: string, assignee = "scout") => {
		const item = await app.book.createTodo?.({
			conversationId: id,
			title,
			assignee,
		});
		if (!item) throw new Error("no item");
		return item;
	};
	const root = `tasks/${task.id}`;
	return {
		task,
		id,
		run,
		add,
		root,
		url: `${root}/completed-todos`,
		board: `${root}/campaigns/${id}/todos`,
	};
}

async function seed(app: App) {
	const a = await outing(app);
	const last = await a.add("newest result");
	const first = await a.add("Title %_🍀");
	const pending = await a.add("still pending %_🍀");
	const note = await app.book.commentTodo?.(first, "private discussion");
	await a.run(async (worker) => {
		expect(worker.ownerCompletedTodos).toBeUndefined();
		await worker.commentTodo?.(first, "second note");
		await worker.completeTodo?.(first, "first result");
		await worker.completeTodo?.(last, "Result %_🍀");
	});
	const exact = `${a.url}/${first.id}`;
	return {
		...a,
		first,
		last,
		pending,
		note,
		exact,
		discussion: `${exact}/discussion`,
	};
}

async function ok<T>(response: Response): Promise<T> {
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	const text = await response.text();
	for (const value of [
		"private task",
		"private opening",
		"boundary",
		"snapshot",
		"ordinal",
		"lease",
		"assignmentGeneration",
	])
		expect(text).not.toContain(JSON.stringify(value));
	return JSON.parse(text);
}
async function denied(response: Response) {
	expect([400, 401, 403, 404]).toContain(response.status);
	expect(await response.text()).not.toMatch(
		/private|threadId|todos|comments|cursor|result|assignee/,
	);
}

describeDb("completed todo owner reads", () => {
	let app: App;
	let forOwner: TaskLedger["forOwner"];
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true });
		forOwner = app.ledger.forOwner;
	}, 30000);
	afterAll(async () => app?.stop());
	afterEach(() => {
		app.ledger.forOwner = forOwner;
		delete app.controls.during;
		delete app.controls.verify;
	});
	const http = (path: string, who = "owner") =>
		rest(app, path, { who, headers: pin(app.principal(who)) });
	const read = async <T = unknown>(path: string) => ok<T>(await http(path));
	test("literal title/result search in completion order, stable totals and off-page detail with its exact thread", async () => {
		const a = await seed(app);
		const other = await seed(app);
		const decoy = await a.add("Title xy🍀");
		await a.run(async (worker) => {
			await worker.completeTodo?.(decoy, "% unrelated");
		});
		const count = app.turns.length;
		expect((await read<TasksView>("tasks?limit=1&query=absent")).todos).toBe(
			true,
		);
		expect(await read(a.board)).toMatchObject({
			total: 1,
			todos: [{ id: a.pending.id, commentCount: 0 }],
		});
		const path = `${a.url}?query=${encodeURIComponent("%_🍀")}&limit=1`;
		const page = await read<TaskCompletedTodosView>(path);
		expect(page).toMatchObject({
			total: 2,
			more: true,
			todos: [{ id: a.last.id, result: "Result %_🍀", commentCount: 0 }],
		});
		expect(await read(`${a.url}?query=tITLe`)).toMatchObject({ total: 2 });
		expect(await read(`${a.url}?query=first%20RESULT`)).toMatchObject({
			total: 1,
			todos: [{ id: a.first.id }],
		});
		expect(await read(`${a.url}?query=private`)).toEqual({
			total: 0,
			todos: [],
			more: false,
		});
		const exact = await read<TaskCompletedTodoView>(a.exact);
		expect(exact).toMatchObject({
			id: a.first.id,
			completedAt: expect.any(String),
			completedBy: "scout",
			sourceConversationId: a.id,
			sourceNumber: 1,
			completionConversationId: a.id,
			completionNumber: 1,
			commentCount: 2,
			threadId: a.note?.threadId,
		});
		const discussion = await read<TaskTodoDiscussionView>(
			`${a.discussion}?limit=1`,
		);
		expect(discussion).toMatchObject({
			threadId: a.note?.threadId,
			comments: [{ text: "second note" }],
			more: true,
		});
		expect(
			await read(`${a.discussion}?${next(discussion.cursor)}`),
		).toMatchObject({
			comments: [{ text: "private discussion" }],
			more: false,
		});
		expect(await read(`${a.url}/${a.last.id}/discussion`)).toEqual({
			threadId: null,
			comments: [],
			more: false,
		});
		expect((await app.book.todo?.(a.last.id))?.threadId).toBeNull();
		const tail = `${path}&${next(page.cursor)}`;
		for (const path of [
			a.exact.replace(a.task.id, other.task.id),
			a.discussion.replace(a.task.id, other.task.id),
			`${a.url}/${a.pending.id}`,
			`${a.url}/${a.pending.id}/discussion`,
			tail.replace(a.task.id, other.task.id),
			tail.replace("%25", "xx"),
			`${a.discussion}?${next(page.cursor)}`,
			`${a.url}/${a.last.id}/discussion?${next(discussion.cursor)}`,
			`${a.url}?limit=0`,
			`${a.url}?history=1`,
			`${a.exact}?limit=1`,
			`${a.discussion}?query=x`,
		])
			await denied(await http(path));
		expect(app.turns.length).toBe(count);
		await a.run(async (worker) => {
			await worker.completeTodo?.(a.pending, "inserted %_🍀");
		});
		expect(await read(tail)).toEqual({ todos: [exact], total: 2, more: false });
		expect(await read(path)).toMatchObject({
			total: 3,
			todos: [{ id: a.pending.id }],
		});
	});

	test("standing handoff preserves origin and discussion; a later retry cannot move the actual completion", async () => {
		const a = await outing(app);
		const item = await a.add("carry over");
		const note = await app.book.commentTodo?.(item, "before transfer");
		const request = await app.book.requestStanding?.({
			taskId: a.task.id,
			requestId: crypto.randomUUID(),
			conversationId: a.id,
		});
		if (!request || !app.book.confirmStanding) throw new Error("no proposal");
		await app.book.confirmStanding({
			id: request.id,
			version: request.version,
			taskId: a.task.id,
			taskVersion: a.task.version,
			source: a.id,
			document: "continue",
			assignee: "scout",
			schedules: [{ kind: "once", date: "2099-01-02", time: "15:30" }],
		});
		const updated = await app.book.get(a.task.id);
		if (!updated) throw new Error("missing task");
		const b = await outing(app, updated);
		await b.run(async (worker) => {
			await worker.commentTodo?.(item, "after transfer");
			await worker.completeTodo?.(item, "checked");
		});
		const c = await outing(app, b.task);
		await c.run(async (worker) => {
			await worker.completeTodo?.(item, "checked");
		});
		const detail = `${a.url}/${item.id}`;
		expect(await read(detail)).toMatchObject({
			completedBy: "scout",
			sourceConversationId: a.id,
			sourceNumber: 1,
			completionConversationId: b.id,
			completionNumber: 2,
			commentCount: 2,
		});
		expect(await read(`${detail}/discussion`)).toMatchObject({
			threadId: note?.threadId,
			comments: [{ text: "after transfer" }, { text: "before transfer" }],
		});
		expect(await read(a.url)).toMatchObject({ total: 1, more: false });
	});

	test("item-only completion has a real finisher but no invented campaign", async () => {
		const a = await outing(app);
		const item = await a.add("isolated", "old");
		app.controls.during = async ({ agent, speaker, channel }) => {
			await app.ledger
				.forTurn({ agent, speaker, channel })
				.completeTodo?.(item, "isolated answer");
		};
		expect(await app.book.startTodo?.(item, crypto.randomUUID())).toBe(
			"answered",
		);
		expect(await read(`${a.url}/${item.id}`)).toMatchObject({
			completedBy: "old",
			sourceNumber: 1,
			sourceConversationId: a.id,
			completionConversationId: null,
			completionNumber: null,
		});
	});

	test("owner pin, origin, read-only methods and old host without scoped history never fall back", async () => {
		const a = await seed(app);
		const paths = [a.url, a.exact, a.discussion];
		for (const path of paths) {
			await denied(await rest(app, path));
			await denied(
				await rest(app, path, {
					origin: "https://foreign.example",
					headers: pin(app.owner),
				}),
			);
			await denied(await http(path, "admin"));
			await denied(await http(path, "other"));
			await denied(
				await rest(app, path, {
					method: "POST",
					headers: pin(app.owner),
					body: "{}",
				}),
			);
		}
		let fallback = false;
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			delete book.ownerCompletedTodos;
			book.ownerTodos = () => {
				fallback = true;
				throw new Error("unscoped fallback");
			};
			return book;
		};
		expect(
			(await read<TasksView>("tasks?limit=1&query=absent")).todos,
		).toBeUndefined();
		for (const path of paths) await denied(await http(path));
		expect(fallback).toBe(false);
	});
});

describeDb("completed todo session lifetime", () => {
	test("login-specific continuations and logout during initial or final task recheck", async () => {
		const app = await bootLogin(true);
		const original = app.ledger.forOwner;
		try {
			const a = await seed(app);
			const sessions = new WebSessions(app.host.context.database(), {
				days: 1,
			});
			async function login() {
				const { token } = await sessions.create(app.actor("owner"), app.owner);
				return {
					token,
					read: (path: string) =>
						rest(app, path, {
							headers: {
								...pin(app.owner),
								cookie: `__Secure-rt_session=${token}`,
							},
						}),
				};
			}
			const first = await login();
			const page = await ok<TaskCompletedTodosView>(
				await first.read(`${a.url}?limit=1`),
			);
			const tail = `${a.url}?${next(page.cursor)}`;
			await denied(await (await login()).read(tail));
			await ok(await first.read(tail));
			for (const path of [a.url, a.exact, a.discussion])
				for (const at of [1, 2]) {
					const who = await login();
					let reads = 0;
					app.ledger.forOwner = (speaker) => {
						const book = original(speaker);
						const scope = book.workScope;
						if (!scope) throw new Error("no source check");
						book.workScope = async (...args) => {
							const result = await scope(...args);
							if (++reads === at) await sessions.end(who.token);
							return result;
						};
						return book;
					};
					await denied(await who.read(path));
					expect(reads).toBe(at);
				}
		} finally {
			app.ledger.forOwner = original;
			await app.stop();
		}
	}, 30000);
});
