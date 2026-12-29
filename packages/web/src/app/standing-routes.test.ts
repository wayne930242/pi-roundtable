import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { TaskLedger, TaskLedgerView, TaskSummary } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import type {
	StandingRequestsView,
	StandingRequestView,
	StandingView,
	TaskSummaryView,
	TasksView,
} from "../api-types.ts";
import { WebSessions } from "../auth/sessions.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff, bootLogin } from "../testing/work-handoff-host.ts";

type App = Awaited<ReturnType<typeof bootHandoff>>;
const pin = (who: string) => ({ "x-task-principal": encodeURIComponent(who) });
const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
});
const request = () => ({ requestId: crypto.randomUUID() });
const once = { kind: "once", date: "2099-01-02", time: "15:30" };
const weekly = { kind: "weekly", weekdays: ["tue", "mon"], time: "08:00" };
const proposal = {
	reason: "private repeated checks %_",
	suggestedSchedule: "every Tuesday",
	futureWork: "check each draft",
};
const decision = { version: 1 };
const confirm = (task: TaskSummary, source: string | null = null) => ({
	...decision,
	taskVersion: task.version,
	source,
	document: "Check numbers. Never send.",
	assignee: "old",
	schedules: [once, weekly],
});
const base = (id: string) => `tasks/${id}/standing`;
const inbox = (id: string) => `${base(id)}/requests`;
async function ok<T>(response: Response): Promise<T> {
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	return JSON.parse(await response.text());
}
async function denied(response: Response, statuses = [400, 401, 403, 404]) {
	expect(statuses).toContain(response.status);
	expect(await response.text()).not.toMatch(
		/private|suggestedSchedule|cursor|document|standing_request|assignee/,
	);
}
async function outing(app: App, previous?: TaskSummary) {
	const task = await app.book.change(
		previous ??
			(await app.book.create({ title: "private task", assignee: "scout" })),
		{ kind: "newSession" },
	);
	const id = task.sessions.at(-1)?.conversationId;
	if (!id || !app.team.taskConversation) throw new Error("missing link");
	const session = await app.team.taskConversation(app.speaker, app.book, id);
	expect((await session.run("private opening")).ok).toBe(true);
	const item = await app.book.createTodo?.({
		conversationId: id,
		assignee: "scout",
		title: "private item",
	});
	if (!item) throw new Error("missing item");
	return { task, id, item, session };
}

describeDb("owner standing routes", () => {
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
	});
	function http(url: string, body?: unknown, who = "owner") {
		return rest(app, url, {
			who,
			headers: pin(app.principal(who)),
			...(body !== undefined && post(body)),
		});
	}
	async function read<T = StandingRequestView>(url: string, body?: unknown) {
		return ok<T>(await http(url, body));
	}
	function observe(fn: (book: TaskLedgerView) => void) {
		app.ledger.forOwner = (speaker) => {
			const book = forOwner(speaker);
			fn(book);
			return book;
		};
	}
	test("a real worker proposal is reviewable; only the chosen outing transfers at confirmation, once", async () => {
		const first = await outing(app);
		const second = await outing(app, first.task);
		const { task } = second;
		const before = await read<TasksView>("tasks?limit=10");
		expect(before.standing).toBe(true);
		expect(before.tasks.find((t) => t.id === task.id)).not.toHaveProperty(
			"standing",
		);
		const finished = await app.book.createTodo?.({
			conversationId: first.id,
			assignee: "scout",
			title: "done before decision",
		});
		if (!finished) throw new Error("missing item");
		let id: string | undefined;
		app.controls.during = async ({ agent, channel, speaker }) => {
			const worker = app.ledger.forTurn({ agent, channel, speaker });
			expect(worker.ownerStanding).toBeUndefined();
			id = (await worker.proposeStanding?.(proposal))?.id;
		};
		expect((await second.session.run("propose")).ok).toBe(true);
		delete app.controls.during;
		expect(id).toBeString();
		const path = `${inbox(task.id)}/${id}`;
		const pending = await read(path);
		expect(pending).toMatchObject({
			...proposal,
			id,
			taskId: task.id,
			conversationId: second.id,
			agent: "scout",
			status: "pending",
			version: 1,
			decidedAt: null,
		});
		expect(JSON.stringify(pending)).not.toMatch(
			/private (opening|item|task)|owner_key|ordinal|snapshot/,
		);
		expect(
			await read<StandingRequestsView>(`${inbox(task.id)}?query=%25_`),
		).toEqual({
			requests: [pending],
			more: false,
		});
		expect(await app.book.standingSchedules?.(task.id)).toEqual([]);
		expect((await app.book.get(task.id))?.standing).toBeUndefined();
		app.controls.during = async ({ agent, channel, speaker }) => {
			await app.ledger
				.forTurn({ agent, channel, speaker })
				.completeTodo?.(finished, "one result");
		};
		expect((await first.session.run("finish")).ok).toBe(true);
		delete app.controls.during;
		expect((await app.book.todo?.(finished.id))?.result).toBe("one result");
		const later = await app.book.createTodo?.({
			conversationId: first.id,
			assignee: "guide",
			title: "newly blocked",
		});
		if (!later) throw new Error("missing later item");
		await app.book.reportTodo?.(later, {
			status: "blocked",
			text: "no source",
		});
		const count = app.turns.length;
		const submit = `${path}/confirm`;
		const input = confirm(task, first.id);
		for (const fields of [
			{ source: null },
			{ source: crypto.randomUUID() },
			{ version: 2 },
			{ taskVersion: 1 },
		])
			await denied(await http(submit, { ...input, ...fields }), [409]);
		expect(await read(path)).toEqual(pending);
		const [a, b] = await Promise.all([
			read(submit, input),
			read(submit, input),
		]);
		expect(a).toEqual(b);
		expect(a).toMatchObject({ status: "confirmed", version: 2, id });
		await denied(await http(submit, { ...input, source: second.id }), [409]);
		await denied(await http(`${path}/refuse`, decision), [409]);
		const board = `tasks/${task.id}/todos`;
		expect(await read(board)).toMatchObject({
			todos: [
				{ id: later.id, assignee: "guide", progress: { status: "blocked" } },
				{ id: first.item.id, assignee: "scout" },
			],
			more: false,
		});
		expect(
			(
				await app.book.listTodosPage?.({
					conversationId: second.id,
					limit: 10,
					history: true,
				})
			)?.todos,
		).toEqual([second.item]);
		const overview = await read<StandingView>(base(task.id));
		expect(overview.settings).toMatchObject({
			...input,
			id,
			taskId: task.id,
			timeZone: expect.any(String),
		});
		expect(overview.schedules).toMatchObject([
			{ slot: 0, recurrence: once, paused: false },
			{ slot: 1, recurrence: weekly, paused: false },
		]);
		expect(overview.schedules[0]?.nextRun).toBeString();
		expect(overview.schedules[1]?.nextRun).toBeString();
		expect(overview.nextRun).toBe(overview.schedules[1]?.nextRun ?? null);
		const detail = await read<TaskSummaryView>(`tasks/${task.id}`);
		expect(detail).toMatchObject({
			standing: true,
			nextRun: overview.nextRun,
			description: input.document,
			assignee: input.assignee,
			version: task.version + 2,
		});
		expect(
			(await read<TasksView>("tasks?limit=10")).tasks.find(
				(t) => t.id === task.id,
			),
		).toMatchObject({ standing: true, nextRun: overview.nextRun });
		const at = { id, taskVersion: detail.version };
		const schedule = `${base(task.id)}/schedules`;
		await denied(
			await http(`${schedule}/1/remove`, { ...at, taskVersion: task.version }),
			[409],
		);
		await denied(
			await http(`${schedule}/1/remove`, { ...at, id: crypto.randomUUID() }),
			[409],
		);
		await read(`${schedule}/0/remove`, at);
		await read(`${schedule}/1/pause`, at);
		expect(await read(submit, input)).toEqual(a);
		expect(await read(base(task.id))).toMatchObject({
			nextRun: null,
			schedules: [{ slot: 1, paused: true, nextRun: null }],
		});
		expect(await read(`tasks/${task.id}`)).toMatchObject({
			standing: true,
			nextRun: null,
		});
		expect(
			(await read<TasksView>("tasks")).tasks.find((t) => t.id === task.id),
		).toMatchObject({ standing: true, nextRun: null });
		expect((await read<{ todos: unknown[] }>(board)).todos).toHaveLength(2);
		expect(app.turns).toHaveLength(count);
	});

	test("owner request, cancellation and refusal are idempotent and paged by task, filter and login", async () => {
		const task = await app.book.create();
		const other = await app.book.create();
		const list = inbox(task.id);
		const key = request();
		const count = app.turns.length;
		const first = await read(list, key);
		expect(first).toMatchObject({
			status: "pending",
			agent: null,
			conversationId: null,
		});
		expect(await read(list, key)).toEqual(first);
		const cancel = `${list}/${first.id}/cancel`;
		const wrong = `${inbox(other.id)}/${first.id}`;
		await denied(await http(wrong));
		await denied(await http(`${wrong}/cancel`, decision));
		await denied(await http(`${wrong}/confirm`, confirm(other)));
		await denied(await http(cancel, { version: 2 }), [409]);
		const cancelled = await read(cancel, decision);
		expect(cancelled.status).toBe("cancelled");
		expect(await read(cancel, decision)).toEqual(cancelled);
		const second = await read(list, request());
		const refused = await read(`${list}/${second.id}/refuse`, decision);
		expect(refused.status).toBe("refused");
		observe((book) => {
			book.get =
				book.list =
				book.history =
					async () => {
						throw new Error("unpaged fallback");
					};
		});
		const page = await read<StandingRequestsView>(`${list}?limit=1`);
		expect(page.requests).toEqual([refused]);
		if (!page.more) throw new Error("missing cursor");
		await read(list, request());
		const next = `?limit=1&cursor=${encodeURIComponent(page.cursor)}`;
		expect(await read<StandingRequestsView>(list + next)).toEqual({
			requests: [cancelled],
			more: false,
		});
		for (const path of [
			inbox(other.id) + next,
			`${list}${next}&query=x`,
			`${list}${next}x`,
			`${list}?limit=0`,
			`${list}?query=x&query=y`,
		])
			await denied(await http(path));
		expect(await app.book.get(task.id)).toMatchObject({
			...task,
			standingPending: true,
		});
		expect(app.turns).toHaveLength(count);
	});

	test("one-shot standing draft still starts manually on the original path and can continue after removal", async () => {
		const task = await app.book.create({
			work: {},
			description: "original",
			assignee: "scout",
		});
		const current = () => read<TaskSummaryView>(`tasks/${task.id}`);
		expect((await current()).standing).toBeUndefined();
		const count = app.turns.length;
		const { id } = await read(inbox(task.id), request());
		await read(`${inbox(task.id)}/${id}/confirm`, {
			...confirm(task),
			schedules: [once],
		});
		const { version, assignmentVersion } = await current();
		await read(`${base(task.id)}/schedules/0/remove`, {
			id,
			taskVersion: version,
		});
		expect(await read(base(task.id))).toMatchObject({
			schedules: [],
			nextRun: null,
		});
		expect(app.turns).toHaveLength(count);
		expect(
			await read(`tasks/${task.id}/start`, {
				version,
				assignmentVersion,
				...request(),
			}),
		).toMatchObject({ status: "answered" });
		const next = {
			version: (await current()).version,
			assignmentVersion,
			...request(),
		};
		expect(await read(`${base(task.id)}/start`, next)).toMatchObject({
			status: "answered",
		});
		await denied(await http(`${base(task.id)}/start`, next), [409]);
		expect(app.turns).toHaveLength(count + 2);
		expect(app.turns.at(-1)?.text).toContain(confirm(task).document);
	});

	test("strict payloads, exact owner and origin; old hosts cannot fall back to unguarded methods", async () => {
		const { task, id: conversationId } = await outing(app);
		const list = inbox(task.id);
		const count = app.turns.length;
		const key = { ...request(), conversationId };
		const pending = await read(list, key);
		expect(pending.conversationId).toBe(conversationId);
		const path = `${list}/${pending.id}`;
		const input = confirm(task, conversationId);
		const submit = `${path}/confirm`;
		const pause = `${base(task.id)}/schedules/0/pause`;
		const routes = [
			[list],
			[path],
			[base(task.id)],
			[list, key],
			[`${path}/refuse`, decision],
			[submit, input],
			[pause, { id: pending.id, taskVersion: task.version }],
		] as const;
		for (const [url, body] of routes) {
			const init = body ? post(body) : {};
			await denied(await rest(app, url, init));
			for (const who of ["admin", "other"])
				await denied(await http(url, body, who));
			for (const origin of body
				? [null, "https://other.example"]
				: ["https://other.example"])
				await denied(
					await rest(app, url, { ...init, headers: pin(app.owner), origin }),
				);
		}
		for (const fields of [
			{ source: undefined },
			{ source: [conversationId] },
			{ todos: [] },
			{ taskId: task.id },
			{ schedules: [] },
			{ schedules: [{ ...once, prompt: "send" }] },
			{ schedules: [{ ...weekly, weekdays: ["mon", "mon"] }] },
			{ schedules: [{ ...once, date: "2000-01-01" }] },
			{ document: " " },
			{ assignee: "unknown" },
		])
			await denied(await http(submit, { ...input, ...fields }));
		for (const [url, body] of [
			[list, { ...key, agent: "scout" }],
			[`${submit}?x=1`, input],
			[`${path}/confirm/again`, input],
			[pause, {}],
			[`${path}/cancel`, { ...decision, taskId: task.id }],
		] as const)
			await denied(await http(url, body));
		observe((book) => {
			delete book.ownerStanding;
		});
		expect((await read<TasksView>("tasks?limit=10")).standing).toBeUndefined();
		for (const [url, body] of routes) await denied(await http(url, body));
		expect((await app.book.standingRequest?.(pending.id))?.status).toBe(
			"pending",
		);
		expect(app.turns).toHaveLength(count);
	});

	test("losing access during source resolution denies the write; a final loss withholds the receipt", async () => {
		const task = await app.book.create();
		const list = inbox(task.id);
		let at = 1;
		observe((book) => {
			const scope = book.workScope;
			if (!scope) throw new Error("no scope");
			let n = 0;
			book.workScope = async (...args) => {
				const resolved = await scope(...args);
				if (++n === at) app.controls.verify = async () => "other";
				return resolved;
			};
		});
		const rows = async () =>
			(
				await app.book.listStandingRequestsPage?.({
					taskId: task.id,
					limit: 10,
				})
			)?.requests;
		await denied(await http(list, request()));
		expect(await rows()).toEqual([]);
		delete app.controls.verify;
		at = 2;
		await denied(await http(list, request()));
		expect(await rows()).toHaveLength(1);
		delete app.controls.verify;
		await denied(await http(list));
		delete app.controls.verify;
		observe((book) => {
			book.workScope = async () => ({ draftSource: "unreadable" });
		});
		await denied(await http(list));
	});

	test("a final transaction veto rolls back the decision, reassignment, timings and transfer together", async () => {
		const { task, id } = await outing(app);
		const pending = await read(inbox(task.id), request());
		let checks = 0;
		observe((book) => {
			const bind = book.ownerStanding;
			if (!bind) throw new Error("missing guard");
			book.ownerStanding = (guard) =>
				bind({ ...guard, veto: () => guard.veto() || ++checks === 2 });
		});
		await denied(
			await http(`${inbox(task.id)}/${pending.id}/confirm`, confirm(task, id)),
		);
		expect(checks).toBe(2);
		expect(await app.book.get(task.id)).toMatchObject({
			...task,
			standingPending: true,
		});
		expect(await app.book.standingSchedules?.(task.id)).toEqual([]);
		expect((await app.book.standingRequest?.(pending.id))?.status).toBe(
			"pending",
		);
	});
});

describeDb("standing session locks", () => {
	test("a second login cannot use the first cursor; logout before the transaction login lock prevents a decision", async () => {
		const app = await bootLogin(true);
		try {
			const sessions = new WebSessions(app.host.context.database(), {
				days: 1,
			});
			const login = async () =>
				(await sessions.create(app.actor("owner"), app.owner)).token;
			const first = await login(),
				second = await login();
			const task = await app.book.create();
			const list = inbox(task.id);
			const http = (path: string, token: string, body?: unknown) =>
				rest(app, path, {
					headers: {
						...pin(app.owner),
						cookie: `__Secure-rt_session=${token}`,
					},
					...(body !== undefined && post(body)),
				});
			const old = await ok<StandingRequestView>(
				await http(list, first, request()),
			);
			await ok(await http(`${list}/${old.id}/cancel`, first, decision));
			const current = await ok<StandingRequestView>(
				await http(list, first, request()),
			);
			const page = await ok<StandingRequestsView>(
				await http(`${list}?limit=1`, first),
			);
			if (!page.more) throw new Error("missing next page");
			const next = `${list}?cursor=${encodeURIComponent(page.cursor)}`;
			await denied(await http(next, second));
			await ok(await http(next, first));
			const original = app.ledger.forOwner;
			let ended = false;
			app.ledger.forOwner = (speaker) => {
				const book = original(speaker);
				const bind = book.ownerStanding;
				if (!bind) throw new Error("missing guard");
				book.ownerStanding = (guard) =>
					bind({
						...guard,
						checkSession: async (tx) => {
							ended = !!(await sessions.end(first));
							return guard.checkSession(tx);
						},
					});
				return book;
			};
			await denied(
				await http(`${list}/${current.id}/confirm`, first, confirm(task)),
			);
			expect(ended).toBe(true);
			expect((await app.book.standingRequest?.(current.id))?.status).toBe(
				"pending",
			);
			expect(await app.book.get(task.id)).toMatchObject({
				...task,
				standingPending: true,
			});
		} finally {
			await app.stop();
		}
	}, 30000);
});
