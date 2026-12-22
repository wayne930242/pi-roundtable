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
	type TaskSummary,
} from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type { ArchivedHistoryView, TaskClosingView } from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff, bootLogin } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
interface Page {
	campaigns?: { conversationId: string }[];
	closings?: { conversationId: string }[];
	more: boolean;
	cursor?: string;
}
const pin = (principal: string) => ({
	"x-task-principal": encodeURIComponent(principal),
});
const marker = "PaGe%_'\\🍀";
const report = {
	result: "checked 47",
	evidence: "page 23",
	unfinished: [marker],
};
const tie = "2025-02-01T01:02:03.456002Z";

async function prepare(app: App, task?: TaskSummary) {
	const saved = await app.book.change(
		task ??
			(await app.book.create({ assignee: "scout", title: "original brief" })),
		{ kind: "newSession" },
	);
	const id = saved.sessions.at(-1)?.conversationId;
	if (!id) throw new Error("no prepared link");
	return { task: saved, id };
}

async function dispatch(app: App, id: string, input = marker) {
	if (!app.team.taskConversation) throw new Error("no task conversations");
	const session = await app.team.taskConversation(app.speaker, app.book, id);
	expect((await session.run(input)).ok).toBe(true);
}

async function pair(app: App) {
	const one = await prepare(app);
	const two = await prepare(app, one.task);
	await dispatch(app, one.id);
	await dispatch(app, two.id);
	return { taskId: two.task.id, first: one.id, last: two.id };
}

async function page<T = Page>(response: Response): Promise<T> {
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	const text = await response.text();
	for (const field of [
		"source",
		"lease",
		"requestId",
		"turnId",
		"snapshot",
		"ordinal",
		"boundary",
		"messageId",
		"history",
		"sessions",
	])
		expect(text).not.toContain(`"${field}"`);
	return JSON.parse(text);
}
function cursor(result: Page) {
	expect(result.more).toBe(true);
	if (!result.cursor) throw new Error("missing continuation");
	return `cursor=${encodeURIComponent(result.cursor)}`;
}
async function denied(response: Response) {
	expect([400, 401, 403, 404]).toContain(response.status);
	const text = await response.text();
	for (const name of [
		"campaigns",
		"closings",
		"more",
		"cursor",
		"conversationId",
		"brief",
		report.result,
	])
		expect(text).not.toContain(name);
}
const ids = (result: Page) =>
	(result.campaigns ?? result.closings)?.map((row) => row.conversationId);

describeDb("task campaign reads", () => {
	let app: App;
	let forOwner: TaskLedger["forOwner"];
	beforeAll(async () => {
		app = await bootHandoff({ campaigns: true, ownDatabase: true });
		forOwner = app.ledger.forOwner;
	}, 30000);
	afterAll(async () => app?.stop());
	afterEach(() => {
		app.ledger.forOwner = forOwner;
		delete app.controls.during;
		delete app.controls.hide;
		delete app.controls.verify;
		delete app.controls.blocked;
		setSystemTime();
	});
	const read = (url: string, who = "owner") =>
		rest(app, url, { who, headers: pin(app.principal(who)) });
	const get = async (url: string) => page(await read(url));
	function observe(fn: (book: TaskLedgerView) => void) {
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			fn(book);
			return book;
		};
	}
	function closeOnDispatch() {
		app.controls.during = async ({ speaker, agent, channel }) => {
			const worker = app.ledger.forTurn({ speaker, agent, channel });
			if (!worker.closeCampaign) throw new Error("missing closings");
			await worker.closeCampaign(report);
		};
	}

	test("only admissions, stable ties and sub-millisecond order, replay, late backdated dispatch, independent exact lookup", async () => {
		const late = await prepare(app);
		const oldest = await prepare(app, late.task);
		const middle = await prepare(app, oldest.task);
		const newest = await prepare(app, middle.task);
		const legacy = await prepare(app, newest.task);
		const taskId = legacy.task.id;
		const sql = app.host.context.database();
		await sql`UPDATE ledger_events SET campaign_enabled=false WHERE conversation_id=${legacy.id}`;
		for (const row of [newest, oldest, middle, legacy])
			await dispatch(app, row.id);
		expect(await app.book.campaign?.(legacy.id)).toBeUndefined();
		await sql`UPDATE ledger_campaigns SET started_at = CASE WHEN conversation_id=${newest.id} THEN '2025-02-01T01:02:03.456001Z'::timestamptz ELSE ${tie}::timestamptz END
			WHERE conversation_id IN (${oldest.id},${middle.id},${newest.id})`;
		const url = `tasks/${taskId}/campaigns`;
		const first = await get(`${url}?limit=1`);
		expect(ids(first)).toEqual([middle.id]);
		expect(JSON.stringify(first)).not.toContain("opening");
		for (const row of [legacy, late])
			await denied(await read(`${url}/${row.id}`));
		const detail = await get(`${url}/${newest.id}`);
		expect(detail).toMatchObject({
			taskId,
			conversationId: newest.id,
			agent: "scout",
			brief: { title: "original brief" },
			opening: { role: "user", text: marker },
		});
		await dispatch(app, late.id);
		await sql`UPDATE ledger_campaigns SET started_at=${tie}::timestamptz WHERE conversation_id=${late.id}`;
		const next = `${url}?limit=1&${cursor(first)}`;
		const second = await get(next);
		expect(ids(second)).toEqual([oldest.id]);
		expect(ids(await get(next))).toEqual([oldest.id]);
		const last = await get(`${url}?${cursor(second)}`);
		expect(ids(last)).toEqual([newest.id]);
		expect(last.more).toBe(false);
		expect(last.cursor).toBeUndefined();
		expect(ids(await get(url))).toEqual([
			middle.id,
			oldest.id,
			late.id,
			newest.id,
		]);
	});

	test("literal matches use the saved brief, agent and opening, not follow-ups, current task or closings", async () => {
		closeOnDispatch();
		const { task, id } = await prepare(app);
		await dispatch(app, id);
		delete app.controls.during;
		await dispatch(app, id, "later private follow-up");
		const edit = await app.book.change(task, {
			kind: "edit",
			title: "new title",
			description: "replacement",
		});
		const other = await prepare(app, edit);
		await dispatch(app, other.id, "pageXX'\\🍀");
		await app.book.change(other.task, { kind: "archive" });
		const url = `tasks/${task.id}/campaigns`;
		const find = async (q: string) =>
			ids(await get(`${url}?query=${encodeURIComponent(q)}`));
		for (const q of [marker.toLowerCase(), "ORIGINAL BRIEF"])
			expect(await find(q)).toEqual([id]);
		expect(await find("scout")).toEqual([other.id, id]);
		expect(await find("replacement")).toEqual([other.id]);
		for (const q of ["later private", report.result])
			expect(await find(q)).toEqual([]);
		expect(await get(`${url}/${id}`)).toMatchObject({
			brief: { title: "original brief" },
		});
	});

	test("closing pages and detail use only submitted fields; neither resource loads task histories or runs work", async () => {
		closeOnDispatch();
		const { taskId, first, last } = await pair(app);
		const before = await app.book.get(taskId);
		const count = app.turns.length;
		const calls: string[] = [];
		observe((book) => {
			for (const key of [
				"get",
				"list",
				"listPage",
				"history",
				"statusCards",
				"startRun",
			] as const)
				book[key] = async () => {
					calls.push(key);
					throw new Error("unexpected unbounded or active read");
				};
		});
		const root = `tasks/${taskId}`;
		const url = `${root}/closings?limit=1&query=${encodeURIComponent(marker.toLowerCase())}`;
		const head = await get(url);
		expect(ids(head)).toEqual([last]);
		const tail = await get(`${url}&${cursor(head)}`);
		expect(ids(tail)).toEqual([first]);
		expect(tail.more).toBe(false);
		const detail = await page<TaskClosingView>(
			await read(`${root}/closings/${first}`),
		);
		expect(detail).toEqual({
			...report,
			taskId,
			conversationId: first,
			agent: "scout",
			assignmentVersion: 1,
			closedAt: expect.any(String),
		});
		expect(tail.closings).toEqual([detail]);
		expect(await get(`${root}/closings?query=original`)).toEqual({
			closings: [],
			more: false,
		});
		expect(ids(await get(`${root}/campaigns`))).toContain(first);
		await get(`${root}/campaigns/${first}`);
		expect(calls).toEqual([]);
		expect(app.turns.length).toBe(count);
		expect(await app.book.get(taskId)).toEqual(before);
	});

	test("a cursor belongs to one task, endpoint, login, query and lifetime; a detail is never a page", async () => {
		closeOnDispatch();
		const { taskId, first } = await pair(app);
		const other = await app.book.create();
		const continuations = [];
		for (const kind of ["campaigns", "closings"]) {
			const base = `tasks/${taskId}/${kind}`;
			const url = `${base}?limit=1&query=${encodeURIComponent(marker)}`;
			const next = `${url}&${cursor(await get(url))}`;
			continuations.push(next);
			for (const path of [base, `${base}/${first}`, next]) {
				await denied(await rest(app, path));
				await denied(await read(path, "other"));
				await denied(
					await rest(app, path, { headers: pin(app.principal("other")) }),
				);
			}
			for (const path of [
				next.replace(taskId, other.id),
				next.replace(kind, kind === "campaigns" ? "closings" : "campaigns"),
				next.replace("PaGe", "xyz"),
				`${next}=`,
				`${next}&cursor=x`,
				`${base}/${first}?cursor=x`,
				`${base}/${first}/extra`,
				`tasks/${other.id}/${kind}/${first}`,
			])
				await denied(await read(path));
			for (const bad of [
				"limit=0",
				"limit=101",
				"limit=01",
				"limit=1&limit=2",
				"status=open",
				"query=%00",
				"query=a&query=a",
				"cursor=",
			])
				await denied(await read(`${base}?${bad}`));
			await denied(
				await rest(app, base, { method: "POST", headers: pin(app.owner) }),
			);
		}
		setSystemTime(new Date(Date.now() + 3600_000));
		for (const next of continuations) await denied(await read(next));
	});

	test("direct core pages are manager-only and bind the task, actor, filter and expiry", async () => {
		const { taskId, first } = await pair(app);
		const other = await app.book.create();
		const home = `agenttask:${first}` as const;
		const worker = app.ledger.forTurn({
			speaker: app.speaker,
			channel: home,
			agent: {
				name: "scout",
				home,
				session: home,
				task: { taskId, conversationId: first },
			},
		});
		const filter = { taskId, query: marker, limit: 1 };
		const head = await app.book.listCampaignsPage?.(filter);
		if (!head?.more) throw new Error("expected a campaign continuation");
		const next = { ...filter, cursor: head.cursor };
		await expect(worker.listCampaignsPage?.(filter)).rejects.toMatchObject({
			code: "denied",
		});
		await expect(worker.workScope?.(taskId)).rejects.toMatchObject({
			code: "denied",
		});
		expect(await app.book.campaign?.(first, other.id)).toBeUndefined();
		for (const bad of [
			{ ...next, taskId: other.id },
			{ ...next, query: "" },
			{ ...filter, limit: 101 },
			{ ...filter, limit: 1.5 },
			{ ...filter, query: "\0" },
		])
			await expect(app.book.listCampaignsPage?.(bad)).rejects.toMatchObject({
				code: "invalid",
			});
		const alias = app.ledger.forOwner({
			...app.speaker,
			id: "another-speaker",
		});
		await expect(alias.listCampaignsPage?.(next)).rejects.toMatchObject({
			code: "invalid",
		});
		setSystemTime(new Date(Date.now() + 3600_000));
		await expect(app.book.listCampaignsPage?.(next)).rejects.toMatchObject({
			code: "invalid",
		});
	});

	test("require the original live verifier and gate before matching and after page or exact lookup", async () => {
		closeOnDispatch();
		const { taskId, first } = await pair(app);
		const root = `tasks/${taskId}`;
		const next = `${root}/campaigns?${cursor(await get(`${root}/campaigns?limit=1`))}`;
		let calls = 0;
		observe((book) => {
			const { listCampaignsPage, closing } = book;
			if (!listCampaignsPage || !closing) throw new Error("missing methods");
			book.listCampaignsPage = async (filter) => {
				calls++;
				const result = await listCampaignsPage(filter);
				app.controls.blocked = true;
				return result;
			};
			book.closing = async (id, cid) => {
				calls++;
				const result = await closing(id, cid);
				app.controls.verify = async () => "other";
				return result;
			};
		});
		let checks = 0;
		app.controls.verify = async () => (++checks === 1 ? "owner" : "other");
		await denied(await read(next));
		expect(calls).toBe(0);
		delete app.controls.verify;
		await denied(await read(next));
		expect(calls).toBe(1);
		delete app.controls.blocked;
		await denied(await read(`${root}/closings/${first}`));
		expect(calls).toBe(2);
	});

	test("draft sources are checked before search and again before delivery; a started child is independent", async () => {
		const room = agentRoomKey(app.surface, "guide");
		await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "private parent text",
		});
		const sources = (await (
			await read("tasks/sources")
		).json()) as ArchivedHistoryView;
		const entry = sources.entries.find((s) => s.room === room);
		if (!entry) throw new Error("missing source");
		const source = JSON.stringify({
			kind: "room",
			room,
			segment: entry.segment,
			generation: entry.generation,
		});
		const draft = await app.book.create({
			assignee: "scout",
			description: "child brief",
			work: { source },
		});
		const url = `tasks/${draft.id}/campaigns`;
		const started = await app.book.create({
			assignee: "scout",
			description: "only this",
			work: { source },
		});
		const { session } = await app.book.startDraft(started, {
			requestId: crypto.randomUUID(),
			recheck: async () => {},
			veto: () => false,
		});
		expect(await get(url)).toEqual({ campaigns: [], more: false });
		let calls = 0;
		observe((book) => {
			const list = book.listCampaignsPage;
			if (!list) throw new Error("missing method");
			book.listCampaignsPage = async (filter) => {
				calls++;
				const result = await list(filter);
				app.controls.hide = room;
				return result;
			};
		});
		await denied(await read(url));
		await denied(await read(url));
		await denied(await read(`tasks/${draft.id}/closings`));
		expect(calls).toBe(1);
		const exact = await get(
			`tasks/${started.id}/campaigns/${session.conversationId}`,
		);
		expect(exact).toMatchObject({ brief: { description: "only this" } });
		expect(JSON.stringify(exact)).not.toContain(room);
	});

	test("a draft can reference a prepared task link, never a different task's link or its campaigns", async () => {
		const parent = await prepare(app);
		const other = await prepare(app);
		await dispatch(app, other.id);
		const branch = (conversationId: string) =>
			app.book.create({
				work: {
					source: JSON.stringify({
						kind: "task",
						taskId: parent.task.id,
						conversationId,
					}),
				},
			});
		const valid = await branch(parent.id),
			wrong = await branch(other.id);
		observe((book) => {
			book.get =
				book.list =
				book.history =
					async () => {
						throw new Error("unexpected source history");
					};
		});
		expect(await get(`tasks/${valid.id}/campaigns`)).toEqual({
			campaigns: [],
			more: false,
		});
		await denied(await read(`tasks/${wrong.id}/campaigns`));
		await denied(await read(`tasks/${valid.id}/campaigns/${other.id}`));
		await denied(await read(`tasks/${wrong.id}/closings`));
	});

	test("a page that expires during the last task check is not delivered", async () => {
		const { taskId } = await pair(app);
		const base = `tasks/${taskId}/campaigns`;
		const next = `${base}?${cursor(await get(`${base}?limit=1`))}`;
		let checks = 0;
		observe((book) => {
			const scope = book.workScope;
			if (!scope) throw new Error("missing task check");
			book.workScope = async (...args) => {
				const record = await scope(...args);
				if (++checks === 2) setSystemTime(new Date(Date.now() + 3600_000));
				return record;
			};
		});
		await denied(await read(next));
		expect(checks).toBe(2);
	});

	test("old hosts never reconstruct a page or exact receipt from links or history", async () => {
		const { taskId, first } = await pair(app);
		observe((book) => {
			delete book.workScope;
			delete book.listCampaignsPage;
			delete book.listClosingsPage;
		});
		for (const kind of ["campaigns", "closings"]) {
			await denied(await read(`tasks/${taskId}/${kind}`));
			await denied(await read(`tasks/${taskId}/${kind}/${first}`));
		}
		expect((await read(`tasks/${taskId}`)).status).toBe(200);
	});
});

describeDb("campaign cursors across OIDC logins", () => {
	test("the same owner in a second login cannot continue the first", async () => {
		const app = await bootLogin(true);
		try {
			const { taskId } = await pair(app);
			const sessions = new WebSessions(app.host.context.database(), {
				days: 1,
			});
			const login = async () => {
				const { token } = await sessions.create(app.actor("owner"), app.owner);
				return { ...pin(app.owner), cookie: `__Secure-rt_session=${token}` };
			};
			const a = await login(),
				b = await login();
			const url = `tasks/${taskId}/campaigns?limit=1`;
			const next = `${url}&${cursor(await page(await rest(app, url, { headers: a })))}`;
			await denied(await rest(app, next, { headers: b }));
			await page(await rest(app, next, { headers: a }));
		} finally {
			await app.stop();
		}
	}, 30000);
});
