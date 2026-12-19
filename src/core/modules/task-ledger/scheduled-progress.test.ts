import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { taskHandoffText } from "../../agents/agent-prompt.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import { zonedInstant } from "../../kernel/time.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { registeredTools, toolNamed } from "../../testing/run-tool.ts";
import { Scheduler } from "../schedules/scheduler.ts";
import type { LedgerTask, TaskSession, TaskSummary } from "./ledger.ts";
import { campaignProgressMigration } from "./schema.ts";

const document = "Review the confirmed table";
const once = { kind: "once", date: "2099-05-01", time: "12:00" } as const;
const branch = { work: { source: "private-link" }, assignee: "scout" };
const submit = () => ({
	requestId: crypto.randomUUID(),
	recheck: async () => {},
	veto: () => false,
});
function must<T>(value: T | undefined): T {
	if (!value) throw new Error("missing receipt");
	return value;
}
const hosts: Awaited<ReturnType<typeof draftHost>>[] = [];
async function boot(campaigns = true, team = crypto.randomUUID()) {
	let clock: Scheduler | undefined;
	const start = spyOn(Scheduler.prototype, "start").mockImplementation(
		function (this: Scheduler) {
			clock = this;
		},
	);
	const h = await draftHost(team, { campaigns }).finally(() =>
		start.mockRestore(),
	);
	hosts.push(h);
	const scheduler = must<Scheduler>(clock);
	const saved = async (id: string) => must(await h.book.get(id));
	return {
		...h,
		saved,
		async tick(time: string = once.time) {
			setSystemTime(zonedInstant(once.date, time));
			try {
				await scheduler.tick();
				await scheduler.idle();
			} finally {
				setSystemTime();
			}
		},
		async schedule(task: TaskSummary, twice = false) {
			const request = must(
				await h.book.requestStanding?.({
					taskId: task.id,
					requestId: crypto.randomUUID(),
				}),
			);
			const confirmed = await h.book.confirmStanding?.({
				id: request.id,
				version: request.version,
				taskId: task.id,
				taskVersion: task.version,
				source: null,
				assignee: "scout",
				document,
				schedules: twice ? [once, { ...once, time: "13:00" }] : [once],
			});
			expect(confirmed?.status).toBe("confirmed");
			const standing = await saved(task.id);
			expect(standing.assignmentVersion).toBe(task.assignmentVersion);
			return standing;
		},
		worker({ agent: name, conversationId, taskId }: TaskSession) {
			const home = taskChannel(conversationId);
			return h.ledger.forTurn({
				speaker: h.speaker,
				channel: home,
				agent: { name, session: home, home, task: { conversationId, taskId } },
			});
		},
	};
}
function notes(task: LedgerTask) {
	return task.history.flatMap(({ change }) =>
		change.kind === "progress" ? [change.text] : [],
	);
}

describeDb("progress across the first actual draft outing", () => {
	afterEach(async () => {
		for (const h of hosts.splice(0)) await h.stop();
	});
	test("same assignee: scheduled tools, summary, history, search and progress receipt exclude all pre-dispatch notes (seed 328)", async () => {
		const h = await boot();
		let seed = 328;
		const secrets = ["%_", "'", "\n", "\\", "\t", "\u0301", "🍀", "\u4e2d"].map(
			(suffix) => {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				return `private-${seed}-${suffix}`;
			},
		);
		let task = await h.book.create({ ...branch, title: "private-title" });
		for (const text of secrets.slice(0, -2))
			task = await h.book.change(task, { kind: "progress", text });
		const { id } = await h.book.change(await h.schedule(task), {
			kind: "progress",
			text: must(secrets.at(-2)),
		});
		// A reservation can wait while the owner writes another note.
		const open = must(h.server.team.taskConversation);
		open.withSubmission = (speaker, manager, request, send) => {
			const start = must(manager.startRun);
			manager.startRun = async (key) => {
				const lease = await start(key);
				await h.book.change(await h.saved(id), {
					kind: "progress",
					text: must(secrets.at(-1)),
				});
				return lease;
			};
			return h.submit(speaker, manager, request, send);
		};
		const shown: unknown[] = [];
		h.runtime.during = async (turn) => {
			const ctx = h.host.sessionContext(turn.agent);
			ctx.speaker = () => turn.speaker;
			ctx.provenance = () => turn.provenance;
			ctx.byMessage = () => turn.byMessage === true;
			for (const name of ["rt", "task_current"]) {
				const tool = must(
					h.host.context
						.sessions()
						.plan.tools.find((t) => t.name === `tool:${name}`),
				);
				const tools = await registeredTools(tool.snapshot().factory(ctx));
				const result = await toolNamed(tools, name).execute(
					"read",
					name === "rt" ? { action: "current" } : {},
				);
				shown.push(JSON.parse(must(result.content[0]?.text)));
			}
		};
		await h.tick();
		expect(h.runtime.turns.map((r) => r.text)).toEqual([
			taskHandoffText(document),
		]);
		const live = await h.saved(id);
		expect(live.work).toEqual(branch.work);
		expect(notes(live)).toEqual(secrets);
		const session = must(live.sessions[0]);
		expect(await h.book.campaign?.(session.conversationId)).toMatchObject({
			brief: { description: document },
		});
		const worker = h.worker(session);
		const detail = must(await worker.get(id));
		const list = await worker.list({ previews: true });
		const hits = [];
		for (const query of secrets) {
			expect(await h.book.list({ query })).toHaveLength(1);
			hits.push(
				(await worker.list({ query })).length,
				must(await worker.listPage?.({ query, limit: 1 })).tasks.length,
			);
		}
		const receipt = await worker.change(live, {
			kind: "progress",
			text: "reviewed",
		});
		expect({
			tools: shown,
			list: list.map((t) => t.progress),
			current: detail.progress,
			history: notes(detail),
			receipt: notes(receipt),
			hits,
		}).toMatchObject({
			tools: [0, 1].map(() => ({
				id,
				progress: "",
				description: document,
				title: "",
				handoff: "",
			})),
			list: [""],
			current: "",
			history: [],
			receipt: ["reviewed"],
			hits: secrets.flatMap(() => [0, 0]),
		});
		expect(JSON.stringify([shown, list, detail, receipt])).not.toContain(
			"private-",
		);
	});

	test("an exact Stop and a veto leave a prepared link, not a progress boundary; the first admitted retry counts", async () => {
		const h = await boot();
		const { id } = await h.schedule(await h.book.create(branch));
		const open = must(h.server.team.taskConversation);
		const stops: (boolean | undefined)[] = [];
		open.withSubmission = (speaker, manager, request, send) => {
			const start = must(manager.startRun);
			manager.startRun = async (key) => {
				const lease = await start(key);
				const live = await h.open(key);
				stops.push(
					await live.stopRequest?.(crypto.randomUUID()),
					await live.stopRequest?.(request.requestId),
				);
				return lease;
			};
			return h.submit(speaker, manager, request, send);
		};
		await h.tick();
		open.withSubmission = h.submit;
		expect(stops).toEqual([false, true]);
		const pending = await h.book.change(await h.saved(id), {
			kind: "progress",
			text: "after stop",
		});
		const link = must(pending.sessions[0]);
		const view = h.worker(link);
		const handle = await h.open(link.conversationId);
		let published = false;
		await expect(
			handle.run(
				"veto",
				async () => {
					published = (await h.book.statusCards()).some(
						(c) =>
							c.conversationId === link.conversationId &&
							c.status === "running",
					);
				},
				() => published,
			),
		).rejects.toThrow();
		expect(published).toBeTrue();
		expect(h.runtime.turns).toHaveLength(0);
		expect(await h.book.campaign?.(link.conversationId)).toBeUndefined();
		const pendingProgress = (await view.get(id))?.progress;
		const next = await h.book.change(pending, {
			kind: "progress",
			text: "after veto",
		});
		expect(next.progress).toBe("after veto");
		h.runtime.stopNext = true;
		expect(await handle.run("actually admitted")).toMatchObject({
			stopped: true,
		});
		expect(await h.book.campaign?.(link.conversationId)).toMatchObject({
			opening: { text: "actually admitted" },
		});
		await view.change(next, { kind: "progress", text: "after admission" });
		expect((await handle.run("resume")).ok).toBeTrue();
		expect({
			pendingProgress,
			visible: notes(must(await view.get(id))),
		}).toEqual({ pendingProgress: "", visible: ["after admission"] });
		expect(notes(await h.saved(id))).toEqual([
			"after stop",
			"after veto",
			"after admission",
		]);
	});

	for (const reassign of [false, true])
		test(`an initial confirmation stopped before dispatch does not expose notes to a later scheduled start (reassign=${reassign})`, async () => {
			const h = await boot();
			const draft = await h.book.create({
				work: {},
				description: document,
				assignee: "scout",
			});
			let stopped = false;
			const request = submit();
			request.recheck = async () => {
				const card = (await h.book.statusCards({ requests: true })).find(
					(c) => c.requestId === request.requestId,
				);
				if (card && !stopped)
					stopped =
						(await (
							await h.open(card.conversationId)
						).stopRequest?.(request.requestId)) === true;
			};
			const first = await h.book.startDraft(draft, request);
			expect(first.status).toBe("stopped");
			expect(
				await h.book.campaign?.(first.session.conversationId),
			).toBeUndefined();
			let pending = await h.saved(draft.id);
			if (reassign) {
				const away = await h.book.change(pending, {
					kind: "assign",
					agent: "guide",
				});
				pending = await h.book.change(away, { kind: "assign", agent: "scout" });
			}
			const waiting = await h.book.change(pending, {
				kind: "progress",
				text: "no admission yet",
			});
			await h.schedule(waiting);
			await h.tick();
			const live = await h.saved(draft.id);
			expect(live.sessions).toHaveLength(2);
			expect(h.runtime.turns).toHaveLength(1);
			expect(
				await h.worker(must(live.sessions[1])).get(draft.id),
			).toMatchObject({
				progress: "",
				history: [],
			});
		});

	test("a repeat timing and the first manual confirmation preserve scheduled work on both links", async () => {
		const h = await boot();
		const { id } = await h.schedule(await h.book.create(branch), true);
		await h.tick();
		const started = await h.saved(id);
		const scout = h.worker(must(started.sessions[0]));
		const report = await scout.change(started, {
			kind: "progress",
			text: "first report",
		});
		await h.book.change(report, { kind: "progress", text: "owner follow-up" });
		await h.tick("13:00");
		await h.tick("13:00");
		const edited = await h.book.change(await h.saved(id), {
			kind: "edit",
			title: "private",
			description: "one-time instructions",
		});
		expect(edited.work?.initial).toBeUndefined();
		expect(edited.sessions).toHaveLength(2);
		expect((await h.worker(must(edited.sessions[1])).get(id))?.progress).toBe(
			"owner follow-up",
		);
		await expect(h.book.startDraft(edited, submit())).rejects.toMatchObject({
			code: "conflict",
		});
		const request = {
			...submit(),
			confirmStandingOnce: must(edited.standingReview),
		};
		const { session } = await h.book.startDraft(edited, request);
		const live = await h.saved(id);
		await expect(h.book.startDraft(live, request)).rejects.toMatchObject({
			code: "conflict",
		});
		expect(live.work?.initial?.version).toBe(edited.version);
		expect(h.runtime.turns.map((r) => r.text)).toEqual(
			[document, document, edited.description].map(taskHandoffText),
		);
		const expected = ["first report", "owner follow-up"];
		expect(notes(live)).toEqual(expected);
		for (const link of [must(started.sessions[0]), session]) {
			const view = h.worker(link);
			const detail = must(await view.get(id));
			const hits = await view.listPage?.({ limit: 1, query: "first report" });
			expect({
				owner: live.progress,
				progress: detail.progress,
				notes: notes(detail),
				sessions: detail.sessions,
				found: hits?.tasks.map((t) => t.progress),
			}).toEqual({
				owner: "owner follow-up",
				progress: "owner follow-up",
				notes: expected,
				sessions: [link],
				found: ["owner follow-up"],
			});
		}
	});

	test("migration replay preserves a recorded admission and never guesses the order of unstamped notes", async () => {
		const h = await boot();
		const { id } = await h.schedule(await h.book.create(branch));
		await h.tick();
		const started = await h.saved(id);
		const link = must(started.sessions[0]);
		const view = h.worker(link);
		const tied = await h.book.change(started, {
			kind: "progress",
			text: "same timestamp",
		});
		// Equal database timestamps must not hide a newer revision on current writers.
		await h.sql`UPDATE ledger_events SET at=(SELECT started_at FROM ledger_campaigns WHERE conversation_id=${link.conversationId})
			WHERE task_id=${id} AND version=${tied.version}`;
		await campaignProgressMigration.up(h.sql);
		expect(notes(must(await view.get(id)))).toEqual(["same timestamp"]);
		// A previous writer did not persist the dispatch revision. A tied note
		// has no evidence of following the dispatch; keep it in owner history.
		await h.sql`UPDATE ledger_turn_requests SET progress_after=NULL WHERE conversation_id=${link.conversationId}`;
		await campaignProgressMigration.up(h.sql);
		expect(notes(must(await view.get(id)))).toEqual([]);
		await view.change(tied, { kind: "progress", text: "later report" });
		expect(notes(must(await view.get(id)))).toEqual(["later report"]);
		expect(await view.list({ query: "same timestamp" })).toEqual([]);
		expect(notes(await h.saved(id))).toEqual([
			"same timestamp",
			"later report",
		]);
	});

	test("a backdated unstamped admission cannot expose the note written after publication", async () => {
		const h = await boot();
		const { id } = await h.schedule(await h.book.create(branch));
		const open = must(h.server.team.taskConversation);
		open.withSubmission = (speaker, manager, request, send) => {
			const start = must(manager.startRun);
			manager.startRun = async (key) => {
				const lease = await start(key);
				await h.book.change(await h.saved(id), {
					kind: "progress",
					text: "before actual start",
				});
				return lease;
			};
			return h.submit(speaker, manager, request, send);
		};
		await h.tick();
		open.withSubmission = h.submit;
		const live = await h.saved(id);
		const link = must(live.sessions[0]);
		const view = h.worker(link);
		// Older writer: link, then owner note, then dispatch with the clock
		// set back between those two recorded times.
		await h.sql`UPDATE ledger_events SET at=CASE WHEN conversation_id IS NULL THEN '2026-01-03'::date ELSE '2026-01-01'::date END WHERE task_id=${id}`;
		await h.sql`UPDATE ledger_turn_requests SET progress_after=NULL WHERE conversation_id=${link.conversationId}`;
		await h.sql`UPDATE ledger_campaigns SET started_at='2026-01-02' WHERE conversation_id=${link.conversationId}`;
		const current = must(await view.get(id));
		const hits = await view.list({ query: "before actual start" });
		const progress = await view.change(live, {
			kind: "progress",
			text: "real report",
		});
		const follow = await h.book.change(progress, {
			kind: "progress",
			text: "owner response",
		});
		const second = await h.book.startDraft(follow, submit());
		const manual = h.worker(second.session);
		expect({
			value: current.progress,
			hits: hits.length,
			receipt: notes(progress),
			manual: notes(must(await manual.get(id))),
			owner: notes(await h.saved(id)),
		}).toEqual({
			value: "",
			hits: 0,
			receipt: ["real report"],
			manual: ["real report", "owner response"],
			owner: ["before actual start", "real report", "owner response"],
		});
	});

	test("after a stopped initial campaign and opt-out, a reassigned legacy session reads its own real task report", async () => {
		const team = crypto.randomUUID();
		const first = await boot(true, team);
		const task = await first.book.create({ ...branch, description: document });
		const request = submit();
		let stopped = false;
		request.recheck = async () => {
			const card = (await first.book.statusCards({ requests: true })).find(
				(c) => c.requestId === request.requestId,
			);
			if (card && !stopped)
				stopped =
					(await (
						await first.open(card.conversationId)
					).stopRequest?.(request.requestId)) === true;
		};
		const original = await first.book.startDraft(task, request);
		expect(original.status).toBe("stopped");
		await must(hosts.pop()).stop();
		const h = await boot(false, team);
		const assigned = await h.book.change(await h.saved(task.id), {
			kind: "assign",
			agent: "guide",
		});
		const prepared = await h.book.change(assigned, { kind: "newSession" });
		const session = must(prepared.sessions.at(-1));
		const worker = h.worker(session);
		const latest = await h.book.change(prepared, {
			kind: "progress",
			text: "before opt-out dispatch",
		});
		expect((await worker.get(task.id))?.progress).toBe("");
		const results: unknown[] = [];
		h.runtime.during = async (turn) => {
			const ctx = h.host.sessionContext(turn.agent);
			ctx.speaker = () => turn.speaker;
			ctx.provenance = () => turn.provenance;
			ctx.byMessage = () => turn.byMessage === true;
			for (const name of ["task_report", "task_current"]) {
				const extension = must(
					h.host.context
						.sessions()
						.plan.tools.find((tool) => tool.name === `tool:${name}`),
				);
				const tools = await registeredTools(extension.snapshot().factory(ctx));
				const result = await toolNamed(tools, name).execute(
					"read",
					name === "task_report"
						? { version: latest.version, text: "real report" }
						: {},
				);
				results.push(JSON.parse(must(result.content[0]?.text)));
			}
		};
		expect(
			(await (await h.open(session.conversationId)).run("do the work")).ok,
		).toBeTrue();
		expect(await h.book.campaign?.(session.conversationId)).toBeUndefined();
		expect(await h.worker(original.session).get(task.id)).toBeUndefined();
		expect((await h.saved(task.id)).progress).toBe("real report");
		expect({
			results,
			history: notes(must(await worker.get(task.id))),
			hits: (await worker.list({ query: "real report" })).map(
				(t) => t.progress,
			),
		}).toMatchObject({
			results: [{ progress: "real report" }, { progress: "real report" }],
			history: ["real report"],
			hits: ["real report"],
		});
	});

	test("an assignment round trip revokes the old campaign and cannot carry its boundary to the new manual opening", async () => {
		const h = await boot();
		const { id } = await h.schedule(await h.book.create(branch));
		await h.tick();
		const first = await h.saved(id);
		const scout = h.worker(must(first.sessions[0]));
		const report = await scout.change(first, {
			kind: "progress",
			text: "previous assignment",
		});
		const away = await h.book.change(report, {
			kind: "assign",
			agent: "guide",
		});
		const back = await h.book.change(away, { kind: "assign", agent: "scout" });
		const latest = await h.book.change(back, {
			kind: "progress",
			text: "new private note",
		});
		const { session } = await h.book.startDraft(latest, {
			...submit(),
			confirmStandingOnce: must(latest.standingReview),
		});
		expect(await scout.get(id)).toBeUndefined();
		expect(await scout.list()).toEqual([]);
		const current = h.worker(session);
		expect(await current.get(id)).toMatchObject({ progress: "", history: [] });
		for (const query of ["previous assignment", "new private note"])
			expect(await current.list({ query })).toEqual([]);
	});

	for (const campaigns of [true, false])
		test(`manual confirmation and plain non-draft progress retain their scope (campaigns=${campaigns})`, async () => {
			const h = await boot(campaigns);
			const initial = await h.book.create({ ...branch, description: document });
			const draft = await h.book.change(initial, {
				kind: "progress",
				text: "draft note",
			});
			const { session } = await h.book.startDraft(draft, submit());
			const worker = h.worker(session);
			expect(await worker.get(initial.id)).toMatchObject({
				progress: "",
				history: [],
			});
			const next = await h.book.change(await h.saved(initial.id), {
				kind: "progress",
				text: "manual progress",
			});
			expect(notes(must(await worker.get(next.id)))).toEqual([
				"manual progress",
			]);
			// An older successful manual handoff still has its exact checked link.
			await h.sql`UPDATE ledger_turn_requests SET progress_after=NULL WHERE conversation_id=${session.conversationId}`;
			expect(notes(must(await worker.get(next.id)))).toEqual([
				"manual progress",
			]);
			const plain = await h.book.change(
				await h.book.create({ assignee: "scout" }),
				{ kind: "progress", text: "not a draft" },
			);
			const prepared = await h.book.change(plain, { kind: "newSession" });
			expect(
				await h.worker(must(prepared.sessions[0])).get(plain.id),
			).toMatchObject({ progress: "not a draft" });
		});
});
