import {
	afterAll,
	afterEach,
	beforeAll,
	expect,
	setSystemTime,
	test,
} from "bun:test";
import {
	agentRoomKey,
	type TaskLedger,
	type TaskLedgerView,
} from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { ArchivedHistoryView, TasksView } from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff, bootLogin } from "../testing/work-handoff-host.ts";

interface Page extends TasksView {
	more: boolean;
	cursor?: string;
}

const ids = (page: TasksView) => page.tasks.map((task) => task.id);
const hidden = "never-show-this-draft";
const pin = (principal: string) => ({
	"x-task-principal": encodeURIComponent(principal),
});

async function body(response: Response): Promise<Page> {
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	const text = await response.text();
	expect(text).not.toContain(hidden);
	return JSON.parse(text);
}

function cursor(page: Page) {
	expect(page.more).toBe(true);
	if (!page.cursor) throw new Error("missing continuation");
	for (const task of page.tasks) expect(page.cursor).not.toContain(task.id);
	return `cursor=${encodeURIComponent(page.cursor)}`;
}

async function denied(response: Response) {
	expect([400, 401, 403, 404]).toContain(response.status);
	const text = await response.text();
	for (const value of [hidden, '"tasks"', '"more"', '"cursor"'])
		expect(text).not.toContain(value);
}

describeDb("ledger task pages over HTTP", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	let forOwner: TaskLedger["forOwner"];
	beforeAll(async () => {
		app = await bootHandoff({ ownDatabase: true });
		forOwner = app.ledger.forOwner;
	}, 30_000);
	afterAll(async () => app?.stop());
	afterEach(() => {
		app.ledger.forOwner = forOwner;
		delete app.controls.blocked;
		delete app.controls.verify;
		delete app.controls.hide;
		setSystemTime();
	});
	const read = (url: string, who = "owner") =>
		rest(app, url, { who, headers: pin(app.principal(who)) });
	const page = async (url: string) => body(await read(url));
	function observe(visit: (book: TaskLedgerView) => void) {
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			visit(book);
			return book;
		};
	}

	test("blank list: exact ties, microseconds, replay, insert, final page and off-page detail", async () => {
		const sql = app.host.context.database();
		const tasks = [];
		for (let i = 0; i < 6; i++)
			tasks.push(await app.book.create({ title: `tie ${i}` }));
		const sorted = tasks
			.map((task) => task.id)
			.sort((a, b) => (a < b ? -1 : 1));
		// The second page crosses a sub-millisecond boundary. A JS Date loses the last three digits.
		await sql`UPDATE ledger_tasks SET updated_at = CASE WHEN id=${sorted[0]} THEN '2025-02-01T01:02:03.456001Z'::timestamptz
			ELSE '2025-02-01T01:02:03.456002Z'::timestamptz END WHERE owner_id=${app.owner}`;
		const expected = [...sorted.slice(1), ...sorted.slice(0, 1)];
		const legacy = await page("tasks");
		expect(ids(legacy)).toEqual(expected);
		expect(Object.keys(legacy).sort()).toEqual(["rules", "tasks"]);
		const first = await page("tasks?limit=2");
		expect(ids(first)).toEqual(expected.slice(0, 2));
		expect(first.rules).toEqual(legacy.rules);
		const offPage = `tasks/${sorted[0]}`;
		const detail = await read(offPage);
		expect(await detail.json()).toMatchObject({
			id: sorted[0],
			history: [{ version: 1 }],
		});
		await denied(await read(offPage, "other"));
		const arrival = await app.book.create({
			title: "inserted after the first page",
		});
		const anchor = first.tasks[1];
		if (!anchor) throw new Error("missing boundary task");
		await app.book.change(anchor, { kind: "assign", agent: "guide" });
		const url = `tasks?limit=1&${cursor(first)}`;
		const second = await page(url);
		expect(ids(second)).toEqual(expected.slice(2, 3));
		expect(ids(await page(url))).toEqual(ids(second));
		const last = await page(`tasks?${cursor(second)}`);
		expect(ids(last)).toEqual(expected.slice(3));
		expect(last.more).toBe(false);
		expect(last.cursor).toBeUndefined();
		expect(ids(await page("tasks?limit=2"))).toContain(arrival.id);
	});

	test("an insert begun before page one but committed afterwards waits for refresh", async () => {
		const sql = app.host.context.database();
		const oldest = await app.book.create({ title: "overlap" });
		const url = "tasks?query=overlap&limit=1";
		const late = crypto.randomUUID();
		const first = await sql.begin(async (tx) => {
			await tx`INSERT INTO ledger_tasks (team_id, owner_id, id, title, description)
				SELECT team_id, owner_id, ${late}, title, description FROM ledger_tasks WHERE id=${oldest.id}`;
			const newest = await app.book.create({ title: "overlap" });
			const result = await page(url);
			expect(ids(result)).toEqual([newest.id]);
			return result;
		});
		expect(ids(await page(`${url}&${cursor(first)}`))).toEqual([oldest.id]);
		expect(ids(await page("tasks?query=overlap&limit=3"))[1]).toBe(late);
	});

	test("a task, not a joined session, takes one slot; search still covers messages, revisions, status and previews", async () => {
		const query = "PaGe%_🗂";
		const old = await app.book.create({ title: query });
		const edited = await app.book.change(old, {
			kind: "edit",
			title: "replacement",
			description: "",
		});
		const one = await app.book.change(
			await app.book.create({ assignee: "scout" }),
			{ kind: "newSession" },
		);
		const session = one.sessions[0];
		if (!session || !app.team.taskConversation) throw new Error("no session");
		const chat = await app.team.taskConversation(
			app.speaker,
			app.book,
			session.conversationId,
		);
		await chat.run(query);
		const two = await app.book.change(one, { kind: "newSession" });
		await app.book.change(await app.book.create({ title: query }), {
			kind: "complete",
		});
		await app.book.create({ title: "PageXX🗂" });
		const url = `tasks?limit=1&query=${encodeURIComponent(query.toLowerCase())}&status=open&previews=1`;
		const first = await page(url);
		expect(ids(first)).toEqual([two.id]);
		expect(first.tasks[0]?.sessions.map((s) => s.conversationId)).toEqual(
			two.sessions.map((s) => s.conversationId),
		);
		expect(first.tasks[0]?.sessions[0]?.preview?.count).toBe(2);
		const last = await page(`${url}&${cursor(first)}`);
		expect(ids(last)).toEqual([edited.id]);
		expect(last.more).toBe(false);
		expect(last.cursor).toBeUndefined();
		expect(
			(await page(url.replace("previews=1", "previews=0"))).tasks[0]
				?.sessions[0]?.preview,
		).toBeUndefined();
	});

	test("a hidden source cannot occupy a slot, advertise another page or reveal an exact match", async () => {
		const room = agentRoomKey(app.surface, "guide");
		await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "draft source",
		});
		const sources = (await (
			await read("tasks/sources")
		).json()) as ArchivedHistoryView;
		const source = sources.entries.find((entry) => entry.room === room);
		if (!source) throw new Error("missing draft source");
		const work = {
			source: JSON.stringify({
				kind: "room",
				room,
				segment: source.segment,
				generation: source.generation,
			}),
		};
		const draft = () => app.book.create({ title: `sparse ${hidden}`, work });
		const tail = await draft();
		const last = await app.book.create({ title: "sparse last" });
		const middle = await draft();
		const first = await app.book.create({ title: "sparse first" });
		const url = "tasks?query=sparse&limit=1";
		const before = await page(url);
		expect(ids(before)).toEqual([first.id]);
		app.controls.hide = room;
		await draft();
		for (const query of [hidden, "no-such-task"])
			await denied(await rest(app, `tasks?query=${query}&limit=1`));
		const a = await page(url);
		expect(ids(a)).toEqual([first.id]);
		expect(ids(await page(`${url}&${cursor(before)}`))).toEqual([last.id]);
		const b = await page(`${url}&${cursor(a)}`);
		expect(ids(b)).toEqual([last.id]);
		expect(b.more).toBe(false);
		expect(b.cursor).toBeUndefined();
		expect(ids(await page("tasks?query=sparse&limit=2"))).toEqual([
			first.id,
			last.id,
		]);
		expect(await page(`tasks?query=${hidden}&limit=1`)).toMatchObject({
			tasks: [],
			more: false,
		});
		for (const task of [middle, tail])
			await denied(await read(`tasks/${task.id}`));
	});

	test("rechecks the source on continuation and never calls the unbounded list for draft links", async () => {
		const sources = [];
		const parents = new Set<string>();
		for (let i = 0; i < 2; i++) {
			const parent = await app.book.change(
				await app.book.create({ assignee: "scout" }),
				{ kind: "newSession" },
			);
			parents.add(parent.id);
			const session = parent.sessions[0];
			if (!session) throw new Error("missing parent link");
			const source = {
				kind: "task",
				taskId: parent.id,
				conversationId: session.conversationId,
			} as const;
			sources.unshift(source);
			await app.book.create({
				title: "linked hit",
				work: { source: JSON.stringify(source) },
			});
		}
		await app.book.create({ title: "linked hit" });
		let lists = 0;
		observe((book) => {
			const list = book.list;
			book.list = (filter) => {
				lists++;
				return list(filter);
			};
		});
		const url = "tasks?query=linked%20hit";
		const first = await page(`${url}&limit=1`);
		const next = `${url}&limit=2&${cursor(first)}`;
		expect((await page(next)).tasks.map((task) => task.work?.source)).toEqual(
			sources,
		);
		expect(lists).toBe(0);
		observe((book) => {
			const get = book.get;
			book.get = async (id) => (parents.has(id) ? undefined : get(id));
		});
		expect(await page(next)).toMatchObject({ tasks: [], more: false });
	});

	test("cursor is bound to owner, filters and expiry; malformed paging never falls back to list", async () => {
		for (let i = 0; i < 3; i++)
			await app.book.create({ title: "private cursor" });
		const url = "tasks?query=private&status=open&previews=1&limit=1";
		const first = await page(url);
		const next = `${url}&${cursor(first)}`;
		await denied(await read(next, "other"));
		for (const bad of [
			next.replace("private", "priv"),
			next.replace("open", "archived"),
			next.replace("previews=1", "previews=0"),
			`${next}&cursor=abc`,
			`${next}=`,
			`${next.slice(0, -2)}zz!`,
			`${url}&cursor=`,
		])
			await denied(await read(bad));
		for (const bad of [
			"limit=0",
			"limit=101",
			"limit=1.1",
			"limit=01",
			"limit=-1",
			"limit=1&limit=2",
			"limit=1&query=x&query=y",
			"limit=1&status=bad",
			"limit=1&previews=2",
			"limit=1&before=abc",
		])
			await denied(await read(`tasks?${bad}`));
		setSystemTime(new Date(Date.now() + 3600_000));
		await denied(await read(next));
		expect(ids(await page(url))).toEqual(ids(first));
	});

	test("a live gate and the original verifier are checked before a page query and again before delivery", async () => {
		for (let i = 0; i < 2; i++)
			await app.book.create({ title: "revoked read" });
		const url = "tasks?query=revoked&limit=1";
		const next = `${url}&${cursor(await page(url))}`;
		let calls = 0;
		observe((book) => {
			const get = book.listPage;
			if (!get) throw new Error("no paging method");
			book.listPage = async (filter) => {
				calls++;
				const result = await get(filter);
				app.controls.blocked = true;
				return result;
			};
		});
		app.controls.blocked = true;
		await denied(await read(next));
		expect(calls).toBe(0);
		delete app.controls.blocked;
		let checks = 0;
		app.controls.verify = async () => (++checks === 1 ? "owner" : "other");
		await denied(await read(next));
		expect(calls).toBe(0);
		delete app.controls.verify;
		await denied(await read(next));
		expect(calls).toBe(1);
	});

	test("the core scopes cursors to an actor and search, and rechecks a delegated session on every call", async () => {
		const query = "scoped";
		const task = await app.book.change(
			await app.book.create({ title: query, assignee: "scout" }),
			{ kind: "newSession" },
		);
		await app.book.create({ title: query });
		const session = task.sessions[0];
		if (!session || !app.book.listPage)
			throw new Error("missing core page support");
		const { conversationId, taskId } = session;
		const home = `agenttask:${conversationId}` as const;
		const worker = app.ledger.forTurn({
			speaker: app.speaker,
			channel: home,
			agent: {
				name: "scout",
				home,
				session: home,
				task: { conversationId, taskId },
			},
		});
		if (!worker.listPage) throw new Error("missing worker paging");
		const start = { query, limit: 1, previews: true };
		const first = await app.book.listPage(start);
		if (!first.more) throw new Error("missing core cursor");
		const next = { ...start, cursor: first.cursor };
		expect((await app.book.listPage(next)).tasks.map((t) => t.id)).toEqual([
			task.id,
		]);
		await expect(worker.listPage(next)).rejects.toMatchObject({
			code: "invalid",
		});
		await expect(
			app.book.listPage({ ...next, query: "" }),
		).rejects.toMatchObject({ code: "invalid" });
		for (const limit of [0, -1, 1.5, 101])
			await expect(
				app.book.listPage({ ...start, limit }),
			).rejects.toMatchObject({ code: "invalid" });
		expect((await worker.listPage(start)).tasks).toEqual(
			await worker.list(start),
		);
		await app.book.change(task, { kind: "assign", agent: "guide" });
		expect(await worker.listPage(start)).toEqual({ tasks: [], more: false });
		expect(await worker.get(task.id)).toBeUndefined();
		setSystemTime(new Date(Date.now() + 3600_000));
		await expect(app.book.listPage(next)).rejects.toMatchObject({
			code: "invalid",
		});
	});

	test("older hosts still support list and get, never an unbounded stand-in for paging", async () => {
		const task = await app.book.create({ title: "legacy task" });
		let lists = 0;
		observe((book) => {
			delete book.listPage;
			const list = book.list;
			book.list = (filter) => {
				lists++;
				return list(filter);
			};
		});
		expect(ids(await page("tasks?query=legacy"))).toEqual([task.id]);
		expect((await read(`tasks/${task.id}`)).status).toBe(200);
		await denied(await read("tasks?query=legacy&limit=1"));
		expect(lists).toBe(1);
	});
});

describeDb("ledger pages with OIDC", () => {
	test("a replacement login of the same actor cannot continue a previous login's page", async () => {
		const app = await bootLogin();
		try {
			const sessions = new WebSessions(app.host.context.database(), {
				days: 1,
			});
			const login = async () => {
				const { token } = await sessions.create(app.actor("owner"), app.owner);
				return {
					token,
					headers: {
						...pin(app.owner),
						cookie: `__Secure-rt_session=${token}`,
					},
				};
			};
			const a = await login(),
				b = await login();
			for (let i = 0; i < 2; i++)
				await app.book.create({ title: "same owner" });
			const url = "tasks?limit=1";
			const first = await body(await rest(app, url, { headers: a.headers }));
			const next = `${url}&${cursor(first)}`;
			expect(
				ids(await body(await rest(app, url, { headers: b.headers }))),
			).toEqual(ids(first));
			await denied(await rest(app, next, { headers: b.headers }));
			await sessions.end(a.token);
			await denied(await rest(app, next, { headers: a.headers }));
		} finally {
			await app.stop();
		}
	}, 30_000);
});
