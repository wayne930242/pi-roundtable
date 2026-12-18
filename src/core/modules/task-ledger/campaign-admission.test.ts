import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { taskHandoffText } from "../../agents/agent-prompt.ts";
import { taskLedger } from "../../builtin/task-ledger.ts";
import { nested } from "../../db/migrations.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import { taskTurnGuard } from "../../domain/task-turn-guard.ts";
import { describeDb, requireDatabase } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import type { TaskLedgerView, TaskSession, TaskSummary } from "./ledger.ts";
import { campaignNumbersMigration } from "./schema.ts";
import { ledgerService } from "./service.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;
const submit = (recheck = async () => {}) => ({
	requestId: crypto.randomUUID(),
	recheck,
	veto: () => false,
});
const draft = {
	title: "hidden title",
	description: "  confirmed\n%_'\\🍀\t",
	assignee: "scout",
	work: { source: "hidden source" },
};

function worker({ speaker, ledger }: Host, session: TaskSession) {
	const { conversationId, taskId, agent: name } = session;
	const home = taskChannel(conversationId);
	return ledger.forTurn({
		speaker,
		channel: home,
		agent: { name, session: home, home, task: { conversationId, taskId } },
	});
}

async function saved(book: TaskLedgerView, id: string) {
	const task = await book.get(id);
	if (!task) throw new Error("missing task");
	return task;
}

async function prepare(book: TaskLedgerView, existing?: TaskSummary) {
	const task = await book.change(
		existing ?? (await book.create({ assignee: "scout" })),
		{ kind: "newSession" },
	);
	const session = task.sessions.at(-1);
	if (!session) throw new Error("missing conversation");
	return { task, session, id: session.conversationId };
}

describeDb("campaign admission at the guarded dispatch", () => {
	let h: Host;
	let pool: SQL;
	let peer: TaskLedgerView;
	beforeAll(async () => {
		h = await draftHost(crypto.randomUUID(), { campaigns: true });
		pool = new SQL(requireDatabase());
		peer = ledgerService(pool, {
			identity: h.identity,
			server: h.server,
			campaigns: true,
		}).ledger.forOwner(h.speaker);
	}, 20_000);
	afterAll(async () => {
		await pool?.close();
		await h?.stop();
	});

	test("a typed new outing cannot first-start a draft or confirm edits and private source material", async () => {
		const { book, runtime } = h;
		const start = book.startCampaign?.bind(book);
		if (!start) throw new Error("missing campaign starter");
		const original = await book.create(draft);
		const before = runtime.turns.length;
		const text = "Recalculate with the latest figures";
		await expect(
			start(original, { ...submit(), from: crypto.randomUUID(), text }),
		).rejects.toMatchObject({ code: "conflict" });
		expect(await saved(book, original.id)).toEqual(original);
		expect(runtime.turns).toHaveLength(before);
		runtime.during = async ({ agent, channel, speaker }) => {
			await h.ledger
				.forTurn({ agent, channel, speaker })
				.closeCampaign?.({ result: "done", evidence: "table", unfinished: [] });
		};
		const initial = await book.startDraft(original, submit()).finally(() => {
			runtime.during = undefined;
		});
		const from = initial.session.conversationId;
		const edited = await book.change(await saved(book, original.id), {
			kind: "edit",
			title: "hidden title",
			description: "hidden unconfirmed edit",
		});
		const request = { ...submit(), text, from };
		const { session } = await start(edited, request);
		expect(runtime.turns.slice(before).map((r) => r.text)).toEqual([
			taskHandoffText(draft.description),
			text,
		]);
		const campaign = await book.campaign?.(session.conversationId);
		expect(campaign).toMatchObject({
			opening: { text },
			brief: { title: "", handoff: "", description: draft.description },
		});
		const scout = worker(h, session);
		expect(await scout.list({ query: "hidden" })).toEqual([]);
		expect(JSON.stringify(await scout.get(original.id))).not.toContain(
			"hidden",
		);
		await expect(
			start(await saved(book, original.id), request),
		).rejects.toMatchObject({ code: "conflict" });
	});

	test("upgrade freezes per-task ties before older writers admit backdated outings", async () => {
		await pool.begin(async (tx) => {
			const schema = `campaign_${crypto.randomUUID().replaceAll("-", "")}`;
			await tx`CREATE SCHEMA ${tx(schema)}`;
			await tx`SET LOCAL search_path TO ${tx(schema)}`;
			await tx`CREATE TABLE ledger_events(conversation_id text,team_id text,owner_id text,task_id text,version int,campaign_document text)`;
			await tx`CREATE TABLE ledger_campaigns(conversation_id text PRIMARY KEY,started_at timestamptz)`;
			await tx`INSERT INTO ledger_events(conversation_id,team_id,owner_id,task_id,version) VALUES ('a','t','o','first',4),('b','t','o','first',5),('c','t','o','second',2),('d','t','o','first',2)`;
			await tx`INSERT INTO ledger_campaigns VALUES ('b','2026-01-01'), ('c','2025-01-01'),('a','2026-01-01')`;
			await campaignNumbersMigration.up(nested(tx));
			await tx`INSERT INTO ledger_campaigns(conversation_id,started_at) VALUES ('d','2024-01-01')`;
			await campaignNumbersMigration.up(nested(tx));
			const rows =
				await tx`SELECT conversation_id AS id, row_number() OVER(PARTITION BY task_id ORDER BY dispatch_order)::int AS n FROM ledger_events JOIN ledger_campaigns USING(conversation_id) ORDER BY id`;
			expect([...rows]).toEqual([
				{ id: "a", n: 1 },
				{ id: "b", n: 2 },
				{ id: "c", n: 1 },
				{ id: "d", n: 3 },
			]);
			await tx`DROP SCHEMA ${tx(schema)} CASCADE`;
		});
	});

	test("a transaction still pending on page one cannot renumber outings or cross the cursor fence", async () => {
		const a = await prepare(h.book),
			b = await prepare(h.book, a.task),
			late = await prepare(h.book, b.task);
		const list = h.book.listCampaignsPage?.bind(h.book);
		if (!list) throw new Error("missing campaigns");
		const taskId = a.task.id;
		await h.sql`UPDATE ledger_events SET campaign_enabled=false WHERE conversation_id=${late.id}`;
		for (const link of [a, b, late])
			expect((await (await h.open(link.id)).run("check")).ok).toBe(true);
		const first = await pool.begin(async (tx) => {
			await tx`SELECT id FROM ledger_tasks WHERE id=${taskId} FOR UPDATE`;
			await tx`INSERT INTO ledger_campaigns(conversation_id,request_id,message_id,brief_version,title,description,handoff,started_at)
			SELECT m.conversation_id,r.request_id,m.id,1,'','','','2020-01-01' FROM ledger_turn_requests r JOIN ledger_messages m USING(conversation_id)
			WHERE m.conversation_id=${late.id} AND m.role <> 'assistant'`;
			return list({ taskId, limit: 1 });
		});
		expect(first).toMatchObject({
			total: 2,
			campaigns: [{ number: 2, conversationId: b.id }],
			more: true,
		});
		expect(
			await list({ taskId, limit: 1, cursor: first.cursor }),
		).toMatchObject({
			total: 2,
			campaigns: [{ number: 1, conversationId: a.id }],
			more: false,
		});
		expect(await list({ taskId, limit: 3 })).toMatchObject({
			total: 3,
			campaigns: [
				{ number: 2, conversationId: b.id },
				{ number: 1, conversationId: a.id },
				{ number: 3, conversationId: late.id },
			],
		});
	});

	test("direct speech pins the dispatch revision, not preparation or a later edit, across worker reads, writes and search", async () => {
		const { book } = h;
		const assigned = await book.change(await book.create(), {
			kind: "assign",
			agent: "scout",
			handoff: "only this summary",
		});
		const { task, session, id } = await prepare(book, assigned);
		const handle = await h.open(id);
		const live = await peer.change(task, {
			kind: "edit",
			title: "At dispatch",
			description: "original %_ brief",
		});
		expect((await handle.run("check it")).ok).toBe(true);
		const updated = await book.change(live, {
			kind: "edit",
			title: "New title",
			description: "different job",
		});
		const scout = worker(h, session);
		const pinned = {
			title: live.title,
			description: live.description,
			handoff: assigned.handoff,
		};
		expect(await scout.get(task.id)).toMatchObject({
			...pinned,
			version: updated.version,
		});
		expect(await scout.list({ query: updated.description })).toEqual([]);
		expect(
			(await scout.listPage?.({ limit: 1, query: updated.title }))?.tasks,
		).toEqual([]);
		expect((await scout.list({ query: live.description }))[0]).toMatchObject(
			pinned,
		);
		expect(
			(await scout.listPage?.({ limit: 1, query: live.title }))?.tasks[0],
		).toMatchObject(pinned);
		const progress = await scout.change(updated, {
			kind: "progress",
			text: "line 3",
		});
		expect(progress).toMatchObject({
			...pinned,
			progress: "line 3",
			version: updated.version + 1,
		});
		expect(await book.get(task.id)).toMatchObject({
			title: updated.title,
			description: updated.description,
		});
		const first = await peer.campaign?.(id);
		expect(first).toMatchObject({
			...session,
			startedAt: expect.any(Date),
			brief: { ...pinned, version: live.version },
			opening: {
				role: "user",
				text: "check it",
				turnId: (await book.history(id))?.messages[0]?.turnId,
			},
		});
		await expect(scout.campaign?.(id)).rejects.toMatchObject({
			code: "denied",
		});
		const next = await prepare(book, progress);
		expect(await book.campaign?.(next.id)).toBeUndefined();
		await (await h.open(next.id)).run("recalculate");
		expect(await peer.campaign?.(next.id)).toMatchObject({
			...next.session,
			brief: { version: next.task.version, description: updated.description },
		});
		await handle.run("what was the source?");
		expect(await book.campaign?.(id)).toEqual(first);
		expect(await scout.get(task.id)).toMatchObject(pinned);
		expect(await worker(h, next.session).get(task.id)).toMatchObject({
			description: updated.description,
		});
	});

	test("a peer's ordinary submission cannot dispatch when the running knight closes after its queue check", async () => {
		const { task, id } = await prepare(h.book);
		const guard = taskTurnGuard(peer);
		if (!guard) throw new Error("missing peer guard");
		let dispatch: (() => Promise<boolean>) | undefined;
		let effects = 0;
		h.runtime.during = async ({ agent, channel, speaker }) => {
			const admission = {
				...submit(),
				version: task.version,
				resume: false,
				requireUnclosed: true as const,
			};
			const queued = await guard.reserve(
				h.speaker.principalId,
				task.id,
				id,
				admission.requestId,
				admission,
			);
			if (!(await queued.pending())) throw new Error("expected a queued turn");
			await h.ledger
				.forTurn({ agent, channel, speaker })
				.closeCampaign?.({
					result: "checked",
					evidence: "table",
					unfinished: [],
				});
			dispatch = async () => {
				const lease = await queued.publish(() => {});
				try {
					return await queued.decide(
						lease,
						() => {
							effects++;
							return true;
						},
						undefined,
						{ turnId: crypto.randomUUID(), cancelled: () => false },
					);
				} finally {
					await lease.finish(1, "blocked");
				}
			};
		};
		try {
			expect((await (await h.open(id)).run("finish")).ok).toBe(true);
		} finally {
			h.runtime.during = undefined;
		}
		expect(await peer.closing?.(task.id, id)).toBeDefined();
		if (!dispatch) throw new Error("missing peer");
		await expect(dispatch()).rejects.toMatchObject({ code: "conflict" });
		expect(effects).toBe(0);
	});

	test("a blank task, a prepared link, an open handle and a standalone lease do not dispatch; concurrent retries spend one request", async () => {
		const before = h.runtime.turns.length;
		const { id, session } = await prepare(h.book);
		const one = await h.open(id);
		const two = await h.server.team.taskConversation?.(h.speaker, peer, id);
		if (!two) throw new Error("missing peer handle");
		expect(await peer.resolveSession(id)).toEqual(session);
		await (await peer.startRun(id)).finish(1, "idle");
		expect(await peer.campaign?.(id)).toBeUndefined();
		expect(h.runtime.turns).toHaveLength(before);
		const key = crypto.randomUUID();
		const results = await Promise.allSettled(
			[one, two].map((handle) =>
				handle.run("first", undefined, undefined, key),
			),
		);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		await expect(two.run("retry", undefined, undefined, key)).rejects.toThrow();
		expect(h.runtime.turns).toHaveLength(before + 1);
		expect(await peer.campaign?.(id)).toMatchObject({
			...session,
			opening: { text: "first", role: "user" },
		});
	});

	for (const action of ["stop", "veto", "revoke", "takeover"] as const) {
		test(`${action} after saving and publishing leaves no campaign`, async () => {
			const before = h.runtime.turns.length;
			const { task, id } = await prepare(h.book);
			const handle = await h.open(id);
			const key = crypto.randomUUID();
			let changed = false;
			const recheck = async () => {
				if (
					changed ||
					!(await peer.statusCards()).some((c) => c.conversationId === id)
				)
					return;
				expect(await peer.campaign?.(id)).toBeUndefined();
				changed = true;
				if (action === "stop")
					expect(await (await h.open(id)).stopRequest?.(key)).toBe(true);
				if (action === "revoke")
					await peer.change(task, { kind: "assign", agent: "guide" });
				if (action === "takeover")
					await (await peer.startRun(id)).finish(1, "idle");
			};
			const run = handle.run(
				"not dispatched",
				recheck,
				() => changed && action === "veto",
				key,
			);
			if (action === "stop")
				await expect(run).resolves.toMatchObject({ ok: false, stopped: true });
			else await expect(run).rejects.toThrow();
			expect(changed).toBe(true);
			expect(h.runtime.turns).toHaveLength(before);
			expect((await peer.history(id))?.messages.map((m) => m.text)).toEqual([
				"not dispatched",
			]);
			expect(await peer.campaign?.(id)).toBeUndefined();
			if (action === "revoke") return;
			h.runtime.stopNext = true;
			expect(await handle.run("actually dispatched")).toMatchObject({
				stopped: true,
			});
			expect(await peer.campaign?.(id)).toMatchObject({
				opening: { text: "actually dispatched" },
			});
		});
	}

	test("two tabs confirm once; only the selected document reaches the agent; explicit reconfirmation uses a different main thread", async () => {
		const before = h.runtime.turns.length;
		const original = await h.book.change(await h.book.create(draft), {
			kind: "assign",
			agent: "scout",
			handoff: "hidden summary",
		});
		const results = await Promise.allSettled(
			[h.book, peer].map((tab) => tab.startDraft(original, submit())),
		);
		const winner = results.find((r) => r.status === "fulfilled");
		expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
		if (!winner) throw new Error("no handoff");
		const { session } = winner.value;
		const first = await peer.campaign?.(session.conversationId);
		expect(first).toMatchObject({
			...session,
			brief: {
				title: "",
				description: draft.description,
				handoff: "",
				version: original.version,
			},
			opening: { role: "handoff", text: draft.description },
		});
		expect(JSON.stringify(first)).not.toContain("hidden");
		const started = await saved(h.book, original.id);
		const edited = await peer.change(started, {
			kind: "edit",
			title: "hidden v2",
			description: "second document",
		});
		await expect(h.book.startDraft(edited, submit())).rejects.toMatchObject({
			code: "conflict",
		});
		await expect(
			h.book.change(edited, { kind: "newSession" }),
		).rejects.toMatchObject({ code: "conflict" });
		const resubmitted = submit();
		const attempts = await Promise.allSettled(
			[h.book, peer].map((tab) => tab.startNextCampaign?.(edited, resubmitted)),
		);
		expect(attempts.filter((r) => r.status === "rejected")).toHaveLength(1);
		const next = attempts.find((r) => r.status === "fulfilled")?.value;
		if (!next) throw new Error("missing repeat outing");
		const second = next.session;
		expect(second.conversationId).not.toBe(session.conversationId);
		expect(await h.book.campaign?.(second.conversationId)).toMatchObject({
			...second,
			brief: {
				title: "",
				description: edited.description,
				handoff: "",
				version: edited.version,
			},
		});
		const current = await saved(h.book, original.id);
		expect(current.work).toEqual(started.work);
		await expect(
			h.book.startNextCampaign?.(current, resubmitted),
		).rejects.toMatchObject({ code: "conflict" });
		expect(await h.book.get(original.id)).toEqual(current);
		expect(h.runtime.turns.slice(before).map((t) => t.text)).toEqual(
			[draft.description, edited.description].map(taskHandoffText),
		);
		for (const [link, body, hidden] of [
			[session, draft.description, edited.description],
			[second, edited.description, draft.description],
		] as const) {
			const scout = worker(h, link);
			expect(await scout.get(original.id)).toMatchObject({
				title: "",
				description: body,
				handoff: "",
			});
			expect(await scout.list({ query: hidden })).toEqual([]);
			expect(JSON.stringify(await scout.list({ query: body }))).not.toContain(
				"hidden",
			);
			await expect(
				(await h.open(link.conversationId)).handoff("hidden"),
			).rejects.toMatchObject({ code: "conflict" });
		}
		expect(await peer.campaign?.(session.conversationId)).toEqual(first);
	});

	test("cancel a confirmed opening before dispatch, then use only the original confirmation on manual continuation", async () => {
		const task = await h.book.create(draft);
		const before = h.runtime.turns.length;
		let stopped = false;
		const request = submit(async () => {
			const card = (await peer.statusCards()).find((c) => c.taskId === task.id);
			if (card && !stopped)
				stopped =
					(await (
						await h.open(card.conversationId)
					).stopRequest?.(request.requestId)) === true;
		});
		const { session, status } = await h.book.startDraft(task, request);
		expect(status).toBe("stopped");
		expect(h.runtime.turns).toHaveLength(before);
		expect(await peer.campaign?.(session.conversationId)).toBeUndefined();
		await peer.change(await saved(peer, task.id), {
			kind: "edit",
			title: "no",
			description: "unconfirmed",
		});
		await (await h.open(session.conversationId)).run("continue");
		expect(await peer.campaign?.(session.conversationId)).toMatchObject({
			brief: { description: draft.description, version: task.version },
			opening: { role: "user", text: "continue" },
		});
	});

	test("assignment round trip never restores old worker authority or grants a successor the prior link", async () => {
		const { task, session, id } = await prepare(h.book);
		const handle = await h.open(id);
		await handle.run("opening");
		const first = await peer.campaign?.(id);
		expect(first).toBeDefined();
		const away = await peer.change(task, { kind: "assign", agent: "guide" });
		const back = await h.book.change(away, {
			kind: "assign",
			agent: session.agent,
		});
		const fresh = await prepare(peer, back);
		expect(await worker(h, session).get(task.id)).toBeUndefined();
		await expect(
			worker(h, session).change(fresh.task, { kind: "progress", text: "late" }),
		).rejects.toMatchObject({ code: "not-found" });
		await expect(handle.run("late")).rejects.toThrow();
		await expect(worker(h, fresh.session).campaign?.(id)).rejects.toMatchObject(
			{ code: "denied" },
		);
		expect(await h.book.campaign?.(id)).toEqual(first);
	});
});

// Earlier hosts share the registry but pass only (lease, start) to decide.
// Drop just the new protocol argument; keep the real reservation, queue and database.
function legacyDispatch(manager: object) {
	const guard = taskTurnGuard(manager);
	if (!guard) throw new Error("missing registered guard");
	const reserve = guard.reserve;
	guard.reserve = async (...args) => {
		const reservation = await reserve(...args);
		return {
			...reservation,
			decide: (lease, effect, stopper) =>
				reservation.decide(lease, effect, stopper),
		};
	};
}

describeDb("campaign storage across boots", () => {
	test("a host without the dispatch witness cannot run a campaign, even after opt-out; legacy links still run", async () => {
		const team = crypto.randomUUID();
		const first = await draftHost(team, { campaigns: true });
		let ids: string[];
		try {
			const direct = await prepare(first.book);
			const handoff = await first.book.create(draft);
			const open = first.server.team.taskConversation;
			if (!open?.withSubmission) throw new Error("missing submission");
			const submitDraft = open.withSubmission;
			open.withSubmission = (speaker, manager, request, send) => {
				legacyDispatch(manager);
				return submitDraft(speaker, manager, request, send);
			};
			legacyDispatch(first.book);
			const handle = await open(first.speaker, first.book, direct.id);
			const attempts = await Promise.allSettled([
				handle.run("unsupported speech"),
				first.book.startDraft(handoff, submit()),
			]);
			expect({
				results: attempts.map((r) => r.status),
				turns: first.runtime.turns.map((r) => r.text),
			}).toEqual({ results: ["rejected", "rejected"], turns: [] });
			const initial = (await saved(first.book, handoff.id)).work?.initial;
			if (!initial) throw new Error("missing confirmed link");
			ids = [direct.id, initial.conversationId];
			for (const id of ids)
				expect(await first.book.campaign?.(id)).toBeUndefined();
		} finally {
			await first.stop();
		}
		const after = await draftHost(team);
		try {
			legacyDispatch(after.book);
			const open = after.server.team.taskConversation;
			if (!open) throw new Error("missing task conversations");
			for (const id of ids) {
				const old = await open(after.speaker, after.book, id);
				await expect(old.run("still unsupported")).rejects.toMatchObject({
					code: "denied",
				});
				expect(await after.book.campaign?.(id)).toBeUndefined();
				await (await after.open(id)).run("actual opening");
				expect(await after.book.campaign?.(id)).toMatchObject({
					opening: { text: "actual opening" },
				});
			}
			const legacy = await prepare(after.book);
			const handle = await open(after.speaker, after.book, legacy.id);
			expect((await handle.run("legacy")).ok).toBe(true);
			expect(await after.book.campaign?.(legacy.id)).toBeUndefined();
			expect(after.runtime.turns.map((r) => r.text)).toEqual([
				"actual opening",
				"actual opening",
				"legacy",
			]);
		} finally {
			await after.stop();
		}
	}, 20_000);

	test("legacy links are not backfilled, and repeat migrations, runtime replacement and team moves preserve an admitted campaign", async () => {
		const from = crypto.randomUUID();
		const to = crypto.randomUUID();
		const old = await draftHost(from);
		let legacy: Awaited<ReturnType<typeof prepare>>;
		try {
			legacy = await prepare(old.book);
			await (await old.open(legacy.id)).run("legacy");
			expect(await old.book.campaign?.(legacy.id)).toBeUndefined();
		} finally {
			await old.stop();
		}
		const next = await draftHost(from, { campaigns: true });
		let link: Awaited<ReturnType<typeof prepare>>;
		let campaign: Awaited<ReturnType<NonNullable<TaskLedgerView["campaign"]>>>;
		try {
			await (await next.open(legacy.id)).run("old report");
			expect(await next.book.campaign?.(legacy.id)).toBeUndefined();
			link = await prepare(next.book, legacy.task);
			await (await next.open(link.id)).run("new outing");
			campaign = await next.book.campaign?.(link.id);
			expect(campaign).toMatchObject({
				...link.session,
				opening: { text: "new outing" },
			});
			const migration = taskLedger().migrations?.find(
				(m) => m.name === "campaign-admission",
			);
			if (!migration) throw new Error("missing campaign migration");
			await migration.up(next.sql);
			await migration.up(next.sql);
			expect(await next.book.campaign?.(link.id)).toEqual(campaign);
		} finally {
			await next.stop();
		}
		for (const campaigns of [true, false]) {
			const moved = await draftHost(to, {
				campaigns,
				principal: from,
				formerIds: [from],
			});
			try {
				expect(moved.runtime.turns).toHaveLength(0);
				expect(await moved.book.campaign?.(link.id)).toEqual(campaign);
				await (await moved.open(link.id)).run("explain");
				expect(moved.runtime.turns.map((r) => r.text)).toEqual(["explain"]);
				expect(await moved.book.campaign?.(link.id)).toEqual(campaign);
				expect(await moved.book.campaign?.(legacy.id)).toBeUndefined();
			} finally {
				await moved.stop();
			}
		}
	}, 30_000);
});
