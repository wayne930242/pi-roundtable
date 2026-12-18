import {
	afterAll,
	afterEach,
	beforeAll,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import type { TaskLedger, TaskLedgerView, TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { TaskTodoView as Item } from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff, bootLogin } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
const pin = (principal: string) => ({
	"x-task-principal": encodeURIComponent(principal),
});
const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});
const start = (version = 1) => ({ version, requestId: crypto.randomUUID() });
const note = { assignmentVersion: 1, text: "private note" };
const assign = { version: 1, assignee: "old" };
const input = { title: "check %_🍀", assignee: "scout" };
const next = (cursor: string) => `cursor=${encodeURIComponent(cursor)}`;

// Interpose only on the post-reservation login check. Replaying the same key
// must conflict, proving the interruption was after the durable reservation.
function interrupt(
	app: App,
	check: (recheck: () => Promise<void>) => Promise<void>,
) {
	const original = app.ledger.forOwner;
	app.ledger.forOwner = (speaker) => {
		const book = original(speaker);
		const bind = book.ownerTodos;
		if (bind)
			book.ownerTodos = (guard) =>
				bind({ ...guard, recheck: () => check(guard.recheck) });
		return book;
	};
	return () => {
		app.ledger.forOwner = original;
	};
}

function duringSource(app: App, at: number, revoke: () => Promise<void>) {
	const original = app.ledger.forOwner;
	app.ledger.forOwner = (speaker) => {
		const book = original(speaker);
		const scope = book.workScope;
		if (!scope) throw new Error("no task source check");
		let n = 0;
		book.workScope = async (...args) => {
			const result = await scope(...args);
			if (++n === at) await revoke();
			return result;
		};
		return book;
	};
	return () => {
		app.ledger.forOwner = original;
	};
}

async function seed(app: App, prior?: TaskSummary, title = input.title) {
	const task = await app.book.change(
		prior ??
			(await app.book.create({ assignee: "scout", title: "private task" })),
		{ kind: "newSession" },
	);
	const id = task.sessions.at(-1)?.conversationId;
	if (!id || !app.team.taskConversation) throw new Error("missing campaign");
	const session = await app.team.taskConversation(app.speaker, app.book, id);
	expect((await session.run("private opening")).ok).toBe(true);
	const item = await app.book.createTodo?.({
		...input,
		title,
		conversationId: id,
	});
	if (!item) throw new Error("missing item");
	const standing = `tasks/${task.id}/todos`;
	const board = `tasks/${task.id}/campaigns/${id}/todos`;
	return { task, id, item, standing, board, url: `${board}/${item.id}` };
}

async function promote(app: App, task: TaskSummary, source: string) {
	const request = await app.book.requestStanding?.({
		taskId: task.id,
		requestId: crypto.randomUUID(),
		conversationId: source,
	});
	if (!request || !app.book.confirmStanding) throw new Error("no request");
	await app.book.confirmStanding({
		id: request.id,
		version: request.version,
		taskId: task.id,
		taskVersion: task.version,
		source,
		document: "continue",
		assignee: "scout",
		schedules: [{ kind: "once", date: "2099-01-02", time: "15:30" }],
	});
}

async function result<T>(response: Response): Promise<T> {
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	const text = await response.text();
	for (const field of [
		"requestId",
		"ordinal",
		"boundary",
		"lease",
		"source",
		"assignmentGeneration",
		"channel",
		"history",
		"speaker",
		"session",
	])
		expect(text).not.toContain(`"${field}"`);
	for (const secret of ["private opening", "private task", "private error"])
		expect(text).not.toContain(secret);
	return JSON.parse(text);
}
async function denied(response: Response, statuses = [400, 401, 403, 404]) {
	expect(statuses).toContain(response.status);
	const text = await response.text();
	for (const field of [
		"cursor",
		"comments",
		"todos",
		"threadId",
		"assignee",
		"private",
		input.title,
	])
		expect(text).not.toContain(field);
}

describeDb("owner todo API", () => {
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
		delete app.controls.blocked;
		setSystemTime();
	});
	function http(url: string, body?: unknown, who = "owner") {
		return rest(app, url, {
			who,
			headers: pin(app.principal(who)),
			...(body !== undefined && post(body)),
		});
	}
	async function read<T = unknown>(url: string, body?: unknown) {
		return result<T>(await http(url, body));
	}
	function observe(fn: (book: TaskLedgerView) => void) {
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			fn(book);
			return book;
		};
	}
	test("bounded literal board search, keysets, exact lookup off page, lazy paged thread and assignment never dispatch", async () => {
		const { board, url, item } = await seed(app);
		const count = app.turns.length;
		observe((book) => {
			book.get =
				book.history =
				book.list =
					async () => {
						throw new Error("unexpected history");
					};
		});
		expect(await read(`${url}/discussion`)).toEqual({
			threadId: null,
			comments: [],
			more: false,
		});
		expect((await app.book.todo?.(item.id))?.threadId).toBeNull();
		const child = await read<Item>(board, { ...input, dependsOn: [item.id] });
		expect(child).toMatchObject({
			...input,
			unmetDependencies: 1,
			dependencies: [{ id: item.id, satisfied: false }],
		});
		await read(board, { ...input, title: "check XY🍀" });
		const query = `${board}?limit=1&query=${encodeURIComponent("%_🍀")}`;
		const page = await read<{ todos: Item[]; cursor: string; more: boolean }>(
			query,
		);
		expect(page.todos).toEqual([child]);
		expect(page.more).toBe(true);
		await read(board, input);
		const tail = `${query}&${next(page.cursor)}`;
		const exact = await read(url);
		expect(exact).toEqual({
			...JSON.parse(JSON.stringify(item)),
			createdBy: { kind: "owner" },
			commentCount: 0,
		});
		expect(await read(tail)).toEqual({ todos: [exact], total: 3, more: false });
		const discussion = `${url}/discussion`;
		const first = await read<{ threadId: string }>(discussion, note);
		expect(first).toMatchObject({
			text: note.text,
			agent: null,
			threadId: expect.any(String),
		});
		const second = await read(discussion, { ...note, text: "second" });
		const comments = await read<{ comments: unknown[]; cursor: string }>(
			`${discussion}?limit=1`,
		);
		expect(comments.comments).toEqual([second]);
		const older = `${discussion}?${next(comments.cursor)}`;
		expect(await read(older)).toEqual({
			threadId: first.threadId,
			comments: [first],
			more: false,
		});
		for (const path of [
			tail.replace("%25", "xx"),
			`${tail}&history=1`,
			`${discussion}?${next(page.cursor)}`,
			`${board}/${child.id}/discussion?${next(comments.cursor)}`,
			`${tail}x`,
		])
			await denied(await http(path));
		const assigned = await read(`${url}/assign`, assign);
		expect(assigned).toMatchObject({
			...assign,
			version: 2,
			assignmentVersion: 2,
			threadId: first.threadId,
		});
		await denied(await http(`${url}/assign`, assign), [409]);
		await denied(await http(older));
		await denied(await http(discussion, note), [409]);
		await denied(await http(`${url}/start`, start()), [409]);
		expect(
			await read(discussion, { ...note, assignmentVersion: 2 }),
		).toMatchObject({ threadId: first.threadId });
		setSystemTime(new Date(Date.now() + 3600_000));
		await denied(await http(tail));
		expect(app.turns.length).toBe(count);
	});

	test("the exact board is required for every action, even between two outings on one task", async () => {
		const one = await seed(app);
		const two = await seed(app, one.task);
		const other = await seed(app);
		const count = app.turns.length;
		const wrong = one.board.replace(one.task.id, other.task.id);
		for (const board of [wrong, one.standing]) {
			await denied(await http(board));
			await denied(await http(board, input));
		}
		await denied(await http(two.board, { ...input, dependsOn: [one.item.id] }));
		for (const base of [wrong, other.board, two.board, one.standing]) {
			const url = `${base}/${one.item.id}`;
			for (const [suffix, body] of [
				[""],
				["/discussion"],
				["/discussion", note],
				["/start", start()],
				["/stop", { requestId: crypto.randomUUID() }],
				["/assign", assign],
			] as const)
				await denied(await http(url + suffix, body));
		}
		expect(await app.book.todo?.(one.item.id)).toEqual(one.item);
		expect(app.turns.length).toBe(count);
		expect((await read<{ todos: Item[] }>(one.board)).todos).toHaveLength(1);
	});

	test("standing membership is per item; a recipient with no campaign continues only the same thread and records a result", async () => {
		const one = await seed(app);
		const two = await seed(app, one.task);
		const finished = await read<Item>(one.board, {
			...input,
			title: "completed before transfer",
		});
		const thread = await read(`${one.url}/discussion`, note);
		const assigned = await read<Item>(`${one.url}/assign`, assign);
		const run = async (url: string, item: Item) => {
			let comments: unknown;
			app.controls.during = async ({ agent, speaker, channel }) => {
				const worker = app.ledger.forTurn({ agent, speaker, channel });
				expect(worker.ownerTodos).toBeUndefined();
				await expect(worker.todo?.(two.item.id)).rejects.toMatchObject({
					code: "denied",
				});
				comments = await worker.todoDiscussionPage?.({ id: item.id, limit: 5 });
				await worker.completeTodo?.(item, "saved result");
			};
			expect(await read(`${url}/start`, start(item.version))).toEqual({
				status: "answered",
			});
			delete app.controls.during;
			return JSON.parse(JSON.stringify(comments));
		};
		await run(`${one.board}/${finished.id}`, finished);
		await promote(app, two.task, one.id);
		const { standing } = one;
		const target = `${standing}/${assigned.id}`;
		expect(await read(standing)).toEqual({
			todos: [assigned],
			total: 1,
			more: false,
		});
		for (const id of [two.item.id, finished.id]) {
			await denied(await http(`${standing}/${id}`));
			await denied(await http(`${standing}/${id}/discussion`));
		}
		expect(await read(target)).toEqual(assigned);
		const current = await app.book.get(one.task.id);
		if (!current) throw new Error("missing standing task");
		const later = await seed(app, current);
		const continued = `${later.board}/${assigned.id}`;
		expect(await read(continued)).toEqual(assigned);
		expect(await read(`${continued}/discussion`)).toMatchObject({
			comments: [thread],
		});
		await denied(await http(`${two.board}/${assigned.id}`));
		await denied(await http(`${later.board}/${finished.id}`));
		await denied(await http(`${standing}?history=1`));
		const head = await read<{ cursor: string; todos: Item[] }>(
			`${standing}?limit=1`,
		);
		expect(head.todos.map((row) => row.id)).toEqual([later.item.id]);
		expect(await read(`${standing}?${next(head.cursor)}`)).toEqual({
			todos: [assigned],
			total: 2,
			more: false,
		});
		await denied(await http(`${later.board}?${next(head.cursor)}`));
		expect(await run(target, assigned)).toMatchObject({
			threadId: assigned.threadId,
			comments: [thread],
		});
		const turn = app.turns.at(-1);
		expect(turn?.agent?.name).toBe("old");
		expect(turn?.agent?.task).toBeUndefined();
		expect(JSON.stringify(turn)).not.toContain("private");
		expect(await read(standing)).toMatchObject({
			todos: [{ id: later.item.id }],
			more: false,
		});
		expect(await read(target)).toMatchObject({
			result: "saved result",
			completedAt: expect.any(String),
		});
		expect(await read(`${target}/discussion`)).toMatchObject({
			comments: [thread],
		});
		expect(await read(`${one.board}?history=1`)).toMatchObject({
			todos: [{ id: later.item.id }, { id: finished.id }, { id: assigned.id }],
		});
		await denied(await http(`${target}/discussion`, note), [409]);
	});

	test("concurrent starts and stops spend only one request and never target a sibling or replacement", async () => {
		const { board, url, item } = await seed(app, undefined, "hold-open");
		const other = await read<Item>(board, input);
		const count = app.turns.length;
		const key = start();
		const stop = { requestId: key.requestId };
		const run = http(`${url}/start`, key);
		try {
			await until(async () => app.pending.size || undefined, 2000);
			await denied(await http(`${url}/start`, key), [409]);
			await denied(await http(`${url}/start`, start()), [409]);
			expect(await read(`${board}/${other.id}/stop`, stop)).toEqual({
				stopped: false,
			});
			expect(
				await read(`${url}/stop`, { requestId: crypto.randomUUID() }),
			).toEqual({ stopped: false });
			const restore = duringSource(app, 1, async () => {
				app.controls.verify = async () => "other";
			});
			try {
				await denied(await http(`${url}/stop`, stop));
			} finally {
				restore();
				delete app.controls.verify;
			}
			expect(app.stops).toHaveLength(0);
			expect(await read(`${url}/stop`, stop)).toEqual({ stopped: true });
			expect(await result(await run)).toEqual({ status: "stopped" });
			expect(await read(`${url}/stop`, stop)).toEqual({ stopped: false });
			await denied(await http(`${url}/start`, key), [409]);
			expect(app.turns.length).toBe(count + 1);
			expect(app.stops).toHaveLength(1);
			expect(app.stops[0]).toBe(app.turns.at(-1)?.channel);
			expect(await app.book.todo?.(item.id)).toEqual(item);
		} finally {
			for (const finish of app.pending.values())
				finish({ ok: true, text: "cleanup" });
			app.pending.clear();
			await run;
		}
	});

	test("pin, tier, origin, strict input and old hosts: no legacy read or implicit dispatch", async () => {
		const { board, url, item } = await seed(app);
		const count = app.turns.length;
		for (const [path, body] of [
			[board],
			[url],
			[`${url}/discussion`],
			[board, input],
			[`${url}/assign`, assign],
			[`${url}/discussion`, note],
			[`${url}/start`, start()],
			[`${url}/stop`, { requestId: crypto.randomUUID() }],
		] as const) {
			const init = body ? post(body) : {};
			await denied(await rest(app, path, init));
			for (const who of ["admin", "other"])
				await denied(await http(path, body, who));
			for (const origin of body
				? [null, "https://other.example"]
				: ["https://other.example"])
				await denied(
					await rest(app, path, { ...init, origin, headers: pin(app.owner) }),
				);
		}
		for (const path of [
			`${board}?limit=0`,
			`${board}?limit=101`,
			`${board}?history=2`,
			`${board}?query=a&query=a`,
			`${url}?limit=1`,
			`${url}/discussion?query=x`,
			`${url}/discussion/extra`,
			`${url}/start`,
		])
			await denied(await http(path));
		for (const [suffix, body] of [
			["complete", { version: 1, result: "mine" }],
			["assign", { ...assign, version: 0 }],
			["start", { ...start(), text: "mine" }],
			["start", { version: 1 }],
			["stop", {}],
			["stop", { requestId: "bad" }],
			["discussion", { ...note, agent: "old" }],
			["discussion?query=x", note],
		] as const)
			await denied(await http(`${url}/${suffix}`, body));
		await denied(
			await http(board, { ...input, conversationId: crypto.randomUUID() }),
		);
		observe((book) => {
			delete book.ownerTodos;
		});
		await denied(await http(url));
		await denied(await http(board));
		await denied(await http(`${url}/start`, start()));
		expect(await app.book.todo?.(item.id)).toEqual(item);
		expect(app.turns.length).toBe(count);
	});

	for (const [phase, at] of [
		["write", 1],
		["dispatch", 2],
		["receipt", 2],
		["gate", 2],
	] as const) {
		test(`a login or gate change during the ${phase} source check blocks the effect or receipt`, async () => {
			const { url, item } = await seed(app);
			const count = app.turns.length;
			const restore = duringSource(app, at, async () => {
				if (phase === "gate") app.controls.blocked = true;
				else app.controls.verify = async () => "other";
			});
			try {
				const response =
					phase === "dispatch"
						? await http(`${url}/start`, start())
						: phase === "gate"
							? await http(url)
							: await http(`${url}/discussion`, note);
				expect(app.turns.length).toBe(count);
				const saved = await app.book.todo?.(item.id);
				if (phase === "receipt")
					expect(saved?.threadId).toEqual(expect.any(String));
				else expect(saved).toEqual(item);
				await denied(response);
			} finally {
				restore();
			}
		});
	}

	test("a stale reservation cannot launch after reassignment, a missing source or a last-moment veto", async () => {
		const { url, item, board } = await seed(app);
		const count = app.turns.length;
		const key = start();
		const restore = interrupt(app, async (recheck) => {
			await app.book.assignTodo?.(item, "old");
			await recheck();
		});
		try {
			await denied(await http(`${url}/start`, key), [409]);
		} finally {
			restore();
		}
		await denied(await http(`${url}/start`, { ...key, version: 2 }), [409]);
		let inspected = 0;
		observe((book) => {
			book.workScope = async () => ({ draftSource: "unreadable" });
			const bind = book.ownerTodos;
			if (!bind) throw new Error("missing board");
			book.ownerTodos = (guard) =>
				bind({
					...guard,
					checkSession: async (tx) => {
						inspected++;
						return guard.checkSession(tx);
					},
				});
		});
		await denied(await http(board));
		await denied(await http(`${url}/start`, start(2)));
		expect(inspected).toBe(0);
		let reserved = false;
		let checks = 0;
		observe((book) => {
			const bind = book.ownerTodos;
			if (!bind) throw new Error("missing board");
			book.ownerTodos = (guard) =>
				bind({
					...guard,
					recheck: async () => {
						await guard.recheck();
						reserved = true;
					},
					veto: () => guard.veto() || (reserved && ++checks === 2),
				});
		});
		await denied(await http(`${url}/start`, start(2)));
		expect(checks).toBe(2);
		expect(app.turns.length).toBe(count);
	});

	test("lost gate or verifier after reading or reserving hides data; the same login cannot retry a spent request", async () => {
		const { url, board } = await seed(app);
		const count = app.turns.length;
		const key = start();
		let reserved = false;
		const restore = interrupt(app, async (recheck) => {
			reserved = true;
			app.controls.verify = async () => "other";
			await recheck();
		});
		try {
			await denied(await http(`${url}/start`, key));
		} finally {
			restore();
			delete app.controls.verify;
		}
		expect(reserved).toBe(true);
		await denied(await http(`${url}/start`, key), [409]);
		expect(app.turns.length).toBe(count);
		observe((book) => {
			const bind = book.ownerTodos;
			if (!bind) throw new Error("no board binding");
			book.ownerTodos = (...args) => {
				const bound = bind(...args);
				const list = bound.listTodosPage;
				if (!list) throw new Error("no board reader");
				bound.listTodosPage = async (input) => {
					const page = await list(input);
					app.controls.blocked = true;
					return page;
				};
				return bound;
			};
		});
		await denied(await http(board));
	});
});

describeDb("owner todo login", () => {
	test("a second login cannot page the first; logout after speaker and login resolution prevents dispatch", async () => {
		const app = await bootLogin(true);
		try {
			const { board, url, id } = await seed(app);
			await app.book.createTodo?.({ ...input, conversationId: id });
			const sessions = new WebSessions(app.host.context.database(), {
				days: 1,
			});
			const login = async () =>
				(await sessions.create(app.actor("owner"), app.owner)).token;
			const a = await login(),
				b = await login();
			const request = (path: string, token: string, body?: unknown) =>
				rest(app, path, {
					headers: {
						...pin(app.owner),
						cookie: `__Secure-rt_session=${token}`,
					},
					...(body !== undefined && post(body)),
				});
			const page = await result<{ cursor: string }>(
				await request(`${board}?limit=1`, a),
			);
			await denied(await request(`${board}?${next(page.cursor)}`, b));
			await result(await request(`${board}?${next(page.cursor)}`, a));
			const c = await login();
			const restorePage = duringSource(app, 2, async () => {
				await sessions.end(c);
			});
			try {
				await denied(await request(url, c));
			} finally {
				restorePage();
			}
			const count = app.turns.length;
			let ended: string | undefined;
			const restore = interrupt(app, async (recheck) => {
				await recheck();
				ended = await sessions.end(a);
			});
			const key = start();
			try {
				await denied(await request(`${url}/start`, a, key));
			} finally {
				restore();
			}
			expect(ended).toBeDefined();
			expect(app.turns.length).toBe(count);
			await denied(await request(`${url}/start`, b, key), [409]);
			expect(await result(await request(`${url}/start`, b, start()))).toEqual({
				status: "answered",
			});
		} finally {
			await app.stop();
		}
	}, 30000);
});
