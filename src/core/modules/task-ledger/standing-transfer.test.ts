import { afterEach, expect, test } from "bun:test";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { taskLedger } from "../../builtin/task-ledger.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import type { TaskLedgerView, TaskSummary } from "./ledger.ts";
import { ledgerService } from "./service.ts";

const denied = { code: "denied" };
const conflict = { code: "conflict" };
const invalid = { code: "invalid" };
const transition = { code: "transition" };
const closing = { result: "checked", evidence: "row 1", unfinished: [] };
const once = { kind: "once", date: "2099-01-02", time: "15:30" } as const;
const weekly = {
	kind: "weekly" as const,
	weekdays: ["tue" as const],
	time: "08:00",
};
const brief =
	"Check every incoming draft. Record missing sources. Do not send.";
const submit = () => ({
	requestId: crypto.randomUUID(),
	recheck: async () => {},
	veto: () => false,
});
const page = (conversationId: string) => ({ conversationId, limit: 20 });
const hosts: Awaited<ReturnType<typeof draftHost>>[] = [];
type Host = (typeof hosts)[number];
async function boot(
	team: string = crypto.randomUUID(),
	principal = team,
	campaigns = true,
) {
	const h = await draftHost(team, {
		campaigns,
		principal,
		formerIds: team === principal ? [] : [principal],
	});
	hosts.push(h);
	return h;
}
async function shutdown() {
	for (const h of hosts.splice(0)) await h.stop();
}
function must<T>(item: T | undefined): T {
	if (!item) throw new Error("missing ledger receipt");
	return item;
}
async function during<T>(
	h: Host,
	id: string,
	f: (view: TaskLedgerView) => Promise<T>,
) {
	let out: { result: T } | { error: unknown } | undefined;
	h.runtime.during = async ({ agent, channel, speaker }) => {
		try {
			out = { result: await f(h.ledger.forTurn({ agent, channel, speaker })) };
		} catch (error) {
			out = { error };
		}
	};
	try {
		const turn = await (await h.open(id)).run("check");
		if (!out) throw new Error("no dispatch");
		if ("error" in out) throw out.error;
		expect(turn.ok).toBe(true);
		return out.result;
	} finally {
		h.runtime.during = undefined;
	}
}
async function outing(h: Host, existing?: TaskSummary) {
	const task = await h.book.change(
		existing ??
			(await h.book.create({
				assignee: "scout",
				description: "Check draft A",
			})),
		{ kind: "newSession" },
	);
	const id = must(task.sessions.at(-1)).conversationId;
	expect((await (await h.open(id)).run("start")).ok).toBe(true);
	return { task, id };
}
async function add(
	h: Host,
	conversationId: string,
	title: string,
	assignee = "scout",
	dependsOn: string[] = [],
) {
	return must(
		await h.book.createTodo?.({ conversationId, title, assignee, dependsOn }),
	);
}
async function ask(h: Host, taskId: string, conversationId?: string) {
	return must(
		await h.book.requestStanding?.({
			taskId,
			conversationId,
			requestId: crypto.randomUUID(),
		}),
	);
}
function choice(
	task: TaskSummary,
	request: { id: string; version: number },
	source: string | null,
) {
	return {
		id: request.id,
		version: request.version,
		taskId: task.id,
		taskVersion: task.version,
		source,
		document: brief,
		assignee: "scout",
		schedules: [once, weekly],
	};
}
async function board(h: Host, taskId: string) {
	return must(await h.book.listStandingTodosPage?.({ taskId, limit: 20 }))
		.todos;
}

describeDb("owner confirmation and a single standing board", () => {
	afterEach(shutdown);

	test("choose a different outing than the proposal, not the latest; keep the original live brief, items, dependencies and thread", async () => {
		const h = await boot();
		const a = await outing(h);
		const b = await outing(h, a.task);
		const original = await h.book.campaign?.(a.id);
		const prerequisite = await add(h, a.id, "source");
		const work = await add(h, a.id, "verify", "scout", [prerequisite.id]);
		const sibling = await add(h, b.id, "other draft");
		const proposed = await during(h, b.id, async (view) =>
			must(
				await view.proposeStanding?.({
					reason: "recurs",
					suggestedSchedule: "Tuesdays",
					futureWork: "verify",
				}),
			),
		);
		const request = must(await h.book.standingRequest?.(proposed.id));
		const input = choice(b.task, request, a.id);
		const done = await during(h, a.id, async (v) =>
			must(await v.completeTodo?.(prerequisite, "page 1")),
		);
		const extra = await add(h, a.id, "collect", "guide");
		const wait = must(
			await h.book.reportTodo?.(extra, {
				status: "waiting",
				who: "Ada",
				what: "copy",
			}),
		);
		const note = must(await h.book.commentTodo?.(work, "original thread"));
		const working = must(
			await h.book.reportTodo?.(work, { status: "working", text: "p. 2" }),
		);
		const schedules = await h.sql`SELECT id FROM schedules ORDER BY id`;
		const confirmed = await during(h, a.id, async (v) => {
			const turns = h.runtime.turns.length;
			const cards = await h.book.statusCards();
			const receipt = await h.book.confirmStanding?.(input);
			expect(receipt).toMatchObject({
				id: request.id,
				status: "confirmed",
				version: 2,
			});
			expect(await h.book.statusCards()).toEqual(cards);
			expect(h.runtime.turns).toHaveLength(turns);
			expect(await v.get(a.task.id)).toMatchObject({
				description: "Check draft A",
			});
			expect(await v.list({ query: brief })).toEqual([]);
			expect(await board(h, a.task.id)).toEqual([wait, working]);
			expect(working.dependencies).toEqual([{ id: done.id, satisfied: true }]);
			expect(await v.completeTodo?.(working, "page 2")).toMatchObject({
				result: "page 2",
			});
			return receipt;
		});
		expect(await h.book.campaign?.(a.id)).toEqual(original);
		expect(await h.book.todo?.(done.id)).toEqual(done);
		expect((await h.book.listTodosPage?.(page(b.id)))?.todos).toEqual([
			sibling,
		]);
		expect(await h.book.confirmStanding?.(input)).toEqual(confirmed);
		expect(await board(h, a.task.id)).toEqual([wait]);
		expect(await h.book.list()).toHaveLength(1);
		const updated = must(await h.book.get(a.task.id));
		expect(updated).toMatchObject({
			standing: true,
			description: brief,
			sessions: b.task.sessions,
			assignmentVersion: b.task.assignmentVersion,
		});
		expect(await h.sql`SELECT id FROM schedules ORDER BY id`).toEqual(
			schedules,
		);
		const next = await outing(h, updated);
		expect(await h.book.campaign?.(next.id)).toMatchObject({
			brief: { description: brief },
		});
		await during(h, next.id, async (v) => {
			expect((await v.listTodosPage?.(page(next.id)))?.todos).toEqual([]);
			for (const item of [wait, done, sibling])
				await expect(v.todo?.(item.id)).rejects.toMatchObject(denied);
			expect(
				await v.todoDiscussionPage?.({ id: work.id, limit: 5 }),
			).toMatchObject({ threadId: note.threadId, comments: [note] });
		});
		await during(h, b.id, async (v) => {
			expect((await v.listTodosPage?.(page(b.id)))?.todos).toEqual([sibling]);
			const [foreign] = await Promise.allSettled([v.todo?.(work.id)]);
			expect(foreign).toMatchObject({ status: "rejected", reason: denied });
			expect(await v.closeCampaign?.(closing)).toMatchObject(closing);
		});
	}, 20_000);

	test("draft starts deliver the new handoff, carry work across closing, and never let a stale assignment back in", async () => {
		const h = await boot();
		const task = await h.book.create({
			work: {},
			assignee: "scout",
			description: "first handoff",
		});
		const first = await h.book.startDraft(task, submit());
		const id = first.session.conversationId;
		const before = must(await h.book.get(task.id));
		const item = await add(h, id, "needs source");
		const blocked = must(
			await h.book.reportTodo?.(item, { status: "blocked", text: "no data" }),
		);
		const thread = must(await h.book.commentTodo?.(blocked, "same thread"));
		const input = choice(before, await ask(h, task.id, id), id);
		expect(await h.book.confirmStanding?.(input)).toMatchObject({
			status: "confirmed",
		});
		await during(h, id, async (v) => v.closeCampaign?.(closing));
		const updated = must(await h.book.get(task.id));
		expect(updated.work).toEqual(before.work);
		expect(await h.book.campaign?.(id)).toMatchObject({
			brief: { description: "first handoff" },
		});
		const next = must(await h.book.startNextCampaign?.(updated, submit()));
		const second = next.session.conversationId;
		expect(await h.book.campaign?.(second)).toMatchObject({
			brief: { description: brief },
			opening: { role: "handoff", text: brief },
		});
		await during(h, second, async (v) => {
			expect((await v.listTodosPage?.(page(second)))?.todos).toEqual([
				must(await h.book.todo?.(item.id)),
			]);
			const child = must(
				await v.createTodo?.({
					conversationId: second,
					title: "follow up",
					assignee: "scout",
					dependsOn: [item.id],
				}),
			);
			expect(child.unmetDependencies).toBe(1);
			expect((await v.commentTodo?.(blocked, "same work"))?.threadId).toBe(
				thread.threadId,
			);
			const away = must(await h.book.assignTodo?.(blocked, "guide"));
			await h.book.assignTodo?.(away, "scout");
			await expect(v.todo?.(item.id)).rejects.toMatchObject(denied);
			await expect(v.commentTodo?.(blocked, "stale")).rejects.toMatchObject(
				denied,
			);
		});
		await during(h, second, async (v) => {
			const fresh = must(await v.todo?.(item.id));
			expect(fresh.threadId).toBe(thread.threadId);
			await v.completeTodo?.(fresh, "saved");
			const [child] = must(await v.listTodosPage?.(page(second))).todos;
			expect(child?.dependencies).toEqual([{ id: item.id, satisfied: true }]);
		});
	}, 20_000);

	test("real owner and current login only, no inferred source, mismatched task or stale revision, no unsupported host", async () => {
		const h = await boot();
		const a = await outing(h);
		const b = await outing(h, a.task);
		const other = await outing(h);
		const req = await ask(h, b.task.id);
		const input = choice(b.task, req, a.id);
		const home = agentRoomKey("app", "guide");
		const coordinator = h.ledger.forTurn({
			speaker: h.speaker,
			channel: home,
			agent: { name: "guide", home, session: home },
		});
		const identity = { provider: "transfer", subject: crypto.randomUUID() };
		await h.sql`INSERT INTO principal_identities (provider,subject,principal_id,source) VALUES (${identity.provider},${identity.subject},${h.speaker.principalId},'config')`;
		const linked = h.ledger.forOwner({ ...h.speaker, identity });
		expect(await linked.standingRequest?.(req.id)).toEqual(req);
		await h.sql`DELETE FROM principal_identities WHERE provider=${identity.provider} AND subject=${identity.subject}`;
		for (const v of [
			linked,
			coordinator,
			h.ledger.forOwner({ ...h.speaker, tier: "admin" }),
		])
			await expect(v.confirmStanding?.(input)).rejects.toMatchObject(denied);
		await during(h, a.id, async (v) => {
			await expect(v.confirmStanding?.(input)).rejects.toMatchObject(denied);
		});
		for (const change of [
			{ version: 2 },
			{ taskVersion: a.task.version },
			{ taskId: other.task.id },
		])
			await expect(
				h.book.confirmStanding?.({ ...input, ...change }),
			).rejects.toMatchObject(conflict);
		for (const source of [null, other.id, crypto.randomUUID()])
			await expect(
				h.book.confirmStanding?.({ ...input, source }),
			).rejects.toMatchObject(transition);
		for (const change of [
			{ assignee: "unknown" },
			{ document: " " },
			{ schedules: [] },
			{ schedules: [{ ...once, date: "2020-02-31" }] },
			{ schedules: [{ ...once, date: "2001-02-02" }] },
			{ schedules: [{ ...weekly, weekdays: [] }] },
		])
			await expect(
				h.book.confirmStanding?.({ ...input, ...change }),
			).rejects.toMatchObject(invalid);
		expect(await h.book.standingRequest?.(req.id)).toEqual(req);
		expect(await h.book.get(b.task.id)).toMatchObject({
			...b.task,
			standingPending: true,
		});
		const off = ledgerService(h.sql, {
			identity: h.identity,
			server: h.server,
			campaigns: false,
		});
		expect(off.ledger.forOwner(h.speaker).confirmStanding).toBeUndefined();
		const team = Object.create(h.server.team, {
			taskConversation: { value: undefined },
		});
		const legacy = ledgerService(h.sql, {
			identity: h.identity,
			server: { ...h.server, team },
			campaigns: true,
		});
		await expect(
			legacy.ledger.forOwner(h.speaker).confirmStanding?.(input),
		).rejects.toMatchObject(denied);
		expect(await h.book.get(b.task.id)).toMatchObject({
			...b.task,
			standingPending: true,
		});
		const replaced = await h.book.change(b.task, {
			kind: "assign",
			agent: "guide",
		});
		await expect(h.book.confirmStanding?.(input)).rejects.toMatchObject(
			conflict,
		);
		expect(await h.book.get(b.task.id)).toEqual(replaced);
	});

	test("completion, same approval retries and refusal serialize, different payloads cannot rewrite the decision", async () => {
		const h = await boot();
		const { id, task } = await outing(h);
		const req = await ask(h, task.id, id);
		const input = choice(task, req, id);
		const item = await add(h, id, "race");
		const remaining = await add(h, id, "remaining");
		await during(h, id, async (v) => {
			const [a, b, c, d] = await Promise.all([
				h.book.confirmStanding?.(input),
				h.ledger.forOwner(h.speaker).confirmStanding?.(input),
				v.completeTodo?.(item, "exactly once"),
				v.completeTodo?.(item, "exactly once"),
			]);
			expect(a).toMatchObject({ status: "confirmed" });
			expect(a).toEqual(b);
			expect(c).toEqual(d);
			expect(c?.version).toBe(2);
		});
		expect(await board(h, task.id)).toEqual([remaining]);
		for (const change of [
			{ source: null },
			{ document: "different" },
			{ assignee: "guide" },
			{ schedules: [once] },
		])
			await expect(
				h.book.confirmStanding?.({ ...input, ...change }),
			).rejects.toMatchObject(conflict);
		await expect(h.book.dismissStanding?.(req, "cancel")).rejects.toMatchObject(
			conflict,
		);
		await expect(ask(h, task.id)).rejects.toMatchObject(transition);
		const other = await outing(h);
		const request = await ask(h, other.task.id);
		const second = choice(other.task, request, other.id);
		const results = await Promise.allSettled([
			h.book.dismissStanding?.(request, "refuse"),
			h.book.confirmStanding?.(second),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject(
			conflict,
		);
		const saved = await h.book.standingRequest?.(request.id);
		if (saved?.status === "refused") {
			expect(await h.book.get(other.task.id)).toEqual(other.task);
			await expect(h.book.confirmStanding?.(second)).rejects.toMatchObject(
				conflict,
			);
		} else expect(saved?.status).toBe("confirmed");
	});

	test("all done may close first; confirmation cannot reopen it or create another campaign", async () => {
		const h = await boot();
		const { id, task } = await outing(h);
		const req = await ask(h, task.id, id);
		const item = await add(h, id, "last");
		const saved = await during(h, id, async (v) => {
			await v.completeTodo?.(item, "finished");
			return v.closeCampaign?.(closing);
		});
		const turns = h.runtime.turns.length;
		expect(await h.book.confirmStanding?.(choice(task, req, id))).toMatchObject(
			{ status: "confirmed" },
		);
		expect(await h.book.closing?.(task.id, id)).toEqual(saved);
		expect(await board(h, task.id)).toEqual([]);
		expect((await h.book.get(task.id))?.sessions).toEqual(task.sessions);
		expect(h.runtime.turns).toHaveLength(turns);
		await expect(add(h, id, "no")).rejects.toMatchObject(transition);
	});

	test("an unclosed outing from a prior assignment still needs an explicit selection on the fresh task revision", async () => {
		const h = await boot();
		const { id, task } = await outing(h);
		const item = await add(h, id, "unfinished");
		const req = await ask(h, task.id, id);
		const updated = await h.book.change(task, {
			kind: "assign",
			agent: "guide",
		});
		const input = { ...choice(updated, req, id), assignee: "guide" };
		await expect(
			h.book.confirmStanding?.({ ...input, taskVersion: task.version }),
		).rejects.toMatchObject(conflict);
		await expect(
			h.book.confirmStanding?.({ ...input, source: null }),
		).rejects.toMatchObject(transition);
		expect(await h.book.confirmStanding?.(input)).toMatchObject({
			status: "confirmed",
		});
		expect(await board(h, task.id)).toEqual([item]);
		expect(await h.book.resolveSession(id)).toBeUndefined();
		const next = await outing(h, must(await h.book.get(task.id)));
		await during(h, next.id, async (v) => {
			expect((await v.listTodosPage?.(page(next.id)))?.todos).toEqual([]);
			await expect(v.todo?.(item.id)).rejects.toMatchObject(denied);
		});
	});

	test("changing the task assignee revokes the old outing but does not reassign or dispatch its items", async () => {
		const h = await boot();
		const { task, id } = await outing(h);
		const request = await ask(h, task.id, id);
		const other = await ask(h, task.id);
		const item = await add(h, id, "private");
		const hidden = await add(h, id, "also private");
		const thread = must(await h.book.commentTodo?.(item, "old note"));
		const input = { ...choice(task, request, id), assignee: "guide" };
		const turns = h.runtime.turns.length;
		expect(await h.book.confirmStanding?.(input)).toMatchObject({
			status: "confirmed",
		});
		expect(h.runtime.turns).toHaveLength(turns);
		expect(await h.book.resolveSession(id)).toBeUndefined();
		const updated = must(await h.book.get(task.id));
		expect(updated.assignee).toBe("guide");
		expect(updated.assignmentVersion).toBeGreaterThan(task.assignmentVersion);
		expect(await h.book.todo?.(item.id)).toMatchObject({
			assignee: "scout",
			threadId: thread.threadId,
		});
		await expect(
			h.book.confirmStanding?.(choice(updated, other, null)),
		).rejects.toMatchObject(conflict);
		const next = await outing(h, updated);
		await during(h, next.id, async (v) => {
			expect((await v.listTodosPage?.(page(next.id)))?.todos).toEqual([]);
			await expect(v.todo?.(item.id)).rejects.toMatchObject(denied);
			await expect(
				v.todoDiscussionPage?.({ id: item.id, limit: 1 }),
			).rejects.toMatchObject(denied);
		});
		const before = h.runtime.turns.length;
		const assigned = must(await h.book.assignTodo?.(item, "guide"));
		expect(h.runtime.turns).toHaveLength(before);
		let checked = false;
		h.runtime.during = async ({ agent, speaker, channel }) => {
			const v = h.ledger.forTurn({ agent, speaker, channel });
			expect(
				await v.todoDiscussionPage?.({ id: item.id, limit: 1 }),
			).toMatchObject({ threadId: thread.threadId, comments: [thread] });
			await expect(v.todo?.(hidden.id)).rejects.toMatchObject(denied);
			await expect(v.get(task.id)).rejects.toMatchObject(denied);
			await expect(v.history(id)).rejects.toMatchObject(denied);
			await expect(v.listTodosPage?.(page(next.id))).rejects.toMatchObject(
				denied,
			);
			expect((await v.completeTodo?.(assigned, "recorded"))?.result).toBe(
				"recorded",
			);
			checked = true;
		};
		expect(await h.book.startTodo?.(assigned, crypto.randomUUID())).toBe(
			"answered",
		);
		expect(checked).toBe(true);
		expect(await board(h, task.id)).toEqual([hidden]);
	});

	test("explicit null before any outing, one-time timing, and no auto-archive or implicit run", async () => {
		const h = await boot();
		const task = await h.book.create({ work: {}, description: "one check" });
		const request = await ask(h, task.id);
		const input = { ...choice(task, request, null), schedules: [once] };
		const attempts = await Promise.allSettled([
			h.book.confirmStanding?.({ ...input, source: crypto.randomUUID() }),
			h.book.confirmStanding?.({
				...input,
				schedules: [{ ...once, instant: "2099-01-02T01:01:00.000Z" }],
			}),
		]);
		expect(attempts[0]).toMatchObject({
			status: "rejected",
			reason: transition,
		});
		expect(attempts[1]).toMatchObject({ status: "rejected", reason: invalid });
		expect(await h.book.confirmStanding?.(input)).toMatchObject({
			status: "confirmed",
		});
		expect(await h.book.standingSettings?.(task.id)).toMatchObject(input);
		await ledgerService(h.sql, {
			server: h.server,
			identity: h.identity,
		}).sweep(
			{ all: async () => [] },
			h.queue,
			new Date("2100-01-01T00:00:00Z"),
		);
		const updated = must(await h.book.get(task.id));
		expect(updated).toMatchObject({
			status: "open",
			standing: true,
			sessions: [],
			assignee: "scout",
		});
		expect(h.runtime.turns).toHaveLength(0);
		const disabled = ledgerService(h.sql, {
			identity: h.identity,
			server: h.server,
			campaigns: false,
		});
		await expect(
			disabled.ledger.forOwner(h.speaker).startDraft(updated, submit()),
		).rejects.toMatchObject(denied);
		expect(h.runtime.turns).toHaveLength(0);
		const start = await h.book.startDraft(updated, submit());
		expect(await h.book.campaign?.(start.session.conversationId)).toMatchObject(
			{ opening: { text: brief } },
		);
		const item = await add(h, start.session.conversationId, "first");
		expect(await board(h, task.id)).toEqual([item]);
	});

	test("a late database abort rolls everything back; reboot and a team move preserve exact settings and the live item grant", async () => {
		const team = crypto.randomUUID();
		const h = await boot(team);
		const { id, task } = await outing(h);
		const req = await ask(h, task.id);
		const input = choice(task, req, id);
		const item = await add(h, id, "only this", "guide");
		const hidden = await add(h, id, "not this", "guide");
		const note = must(await h.book.commentTodo?.(item, "original"));
		const key = `reject_${item.id.replaceAll("-", "")}`;
		await h.sql.unsafe(
			`ALTER TABLE ledger_todos ADD CONSTRAINT ${key} CHECK (id <> '${item.id}' OR standing_request_id IS NULL)`,
		);
		try {
			await expect(h.book.confirmStanding?.(input)).rejects.toThrow();
			expect(await h.book.standingRequest?.(req.id)).toEqual(req);
			expect(await h.book.standingSettings?.(task.id)).toBeUndefined();
			expect(await h.book.get(task.id)).toEqual({
				...task,
				standingPending: true,
				check: expect.objectContaining({ state: "checking" }),
			});
		} finally {
			await h.sql.unsafe(`ALTER TABLE ledger_todos DROP CONSTRAINT ${key}`);
		}
		let checked = false;
		h.runtime.during = async ({ agent, speaker, channel }) => {
			const v = h.ledger.forTurn({ agent, speaker, channel });
			await expect(v.confirmStanding?.(input)).rejects.toMatchObject(denied);
			await h.book.confirmStanding?.(input);
			await expect(v.todo?.(hidden.id)).rejects.toMatchObject(denied);
			await expect(
				v.listStandingTodosPage?.({ taskId: task.id, limit: 1 }),
			).rejects.toMatchObject(denied);
			expect((await v.commentTodo?.(item, "still live"))?.threadId).toBe(
				note.threadId,
			);
			checked = true;
		};
		expect(await h.book.startTodo?.(item, crypto.randomUUID())).toBe(
			"answered",
		);
		expect(checked).toBe(true);
		const migration = must(
			taskLedger().migrations?.find((m) => m.name === "standing-transfer"),
		);
		await migration.up(h.sql);
		await migration.up(h.sql);
		const saved = await h.book.standingSettings?.(task.id);
		expect(saved).toMatchObject(input);
		await shutdown();
		for (const target of [team, crypto.randomUUID()]) {
			const next = await boot(target, team);
			expect(await next.book.standingSettings?.(task.id)).toEqual(saved);
			expect(await next.book.confirmStanding?.(input)).toMatchObject({
				status: "confirmed",
			});
			expect((await board(next, task.id)).map((i) => i.id)).toEqual([
				hidden.id,
				item.id,
			]);
			expect(
				(await next.book.todoDiscussionPage?.({ id: item.id, limit: 2 }))
					?.comments,
			).toHaveLength(2);
			expect(next.runtime.turns).toHaveLength(0);
			await shutdown();
		}
	}, 30_000);
});
