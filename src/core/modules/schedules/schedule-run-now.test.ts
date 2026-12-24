import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { SQL } from "bun";
import type { ScheduledOutcome } from "../../contract/channels.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import { silentLogger } from "../../kernel/log.ts";
import { runsAsCreator } from "../../testing/background.ts";
import { describeDb } from "../../testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../../testing/fixture-database.ts";
import { fakePrecheck, fakePrechecks } from "../../testing/prechecks.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import { PgScheduleRuns, scheduleRunsMigration } from "./schedule-run-now.ts";
import {
	type NewSchedule,
	PgScheduleStore,
	type Schedule,
} from "./schedule-store.ts";
import { Scheduler, type SchedulerOptions } from "./scheduler.ts";

const DAY = 86_400_000;
const logger = silentLogger();
let db: ScratchDatabase;
let store: PgScheduleStore;
let other: SQL;

/** Tomorrow, so that nothing is due unless a test says so. */
const later = () => new Date(Date.now() + DAY);
const make = (change: Partial<NewSchedule> = {}) =>
	store.create({
		channel: "web:desk",
		target: "owner",
		title: "Numbers",
		prompt: "Read the numbers.",
		recurrence: {
			kind: "every",
			time: "08:00",
			everyDays: 1,
			startDate: "2026-01-01",
		},
		nextRun: later(),
		createdById: "ada",
		createdByName: "Ada",
		createdTier: "admin",
		...change,
	});
const id = () => crypto.randomUUID();

/** One host process: its own pool, requests, and scheduler, with every turn it started. */
function host(
	options: Partial<SchedulerOptions> & {
		sql?: SQL;
		outcome?: () => Promise<ScheduledOutcome>;
		runsAs?: typeof runsAsCreator;
	} = {},
) {
	const { sql = db.sql, outcome, runsAs = runsAsCreator, ...more } = options;
	const runs = new PgScheduleRuns({ sql, store, runsAs, logger });
	const turns: Schedule[] = [];
	const state = { going: 0, most: 0 };
	const scheduler = new Scheduler({
		store,
		runs,
		logger,
		runner: {
			runsAs,
			runScheduled: async (schedule) => {
				turns.push(schedule);
				state.most = Math.max(state.most, ++state.going);
				try {
					return (await outcome?.()) ?? { status: "ran" };
				} finally {
					state.going--;
				}
			},
		},
		...more,
	});
	return {
		runs,
		scheduler,
		turns,
		state,
		async tick() {
			await scheduler.tick();
			await scheduler.idle();
		},
	};
}
/** A turn that goes on until the test ends it. */
function gate() {
	const started = Promise.withResolvers<void>();
	const end = Promise.withResolvers<ScheduledOutcome>();
	return {
		started: started.promise,
		end: () => end.resolve({ status: "ran" }),
		outcome: () => {
			started.resolve();
			return end.promise;
		},
	};
}
const due = (schedule: Schedule) =>
	db.sql`UPDATE schedules SET next_run = now() - interval '1 second', last_run = now() WHERE id = ${schedule.id}`;

describeDb("a schedule run once, now", () => {
	beforeAll(async () => {
		db = await scratchDatabase();
		for (const migration of [
			...PgScheduleStore.migrations(),
			scheduleRunsMigration,
		])
			await migration.up(db.sql);
		store = await PgScheduleStore.attach(db.sql);
		other = new SQL(db.url, { max: 4 });
	});
	beforeEach(async () => {
		await db.sql`TRUNCATE schedules, schedule_runs`;
	});
	afterAll(async () => {
		await other.close();
		await db.drop();
	});

	test("the next tick runs it as a due one runs: its precheck, its creator, its status; its next run stays", async () => {
		const check = fakePrecheck("sensor", { wake: true, context: "121" });
		const h = host({ prechecks: fakePrechecks(check) });
		const saved = await make({ precheck: "sensor" });
		const requestId = id();
		expect(await h.runs.request(saved.id, { requestId, by: "ada" })).toEqual({
			ok: true,
		});
		expect(await h.runs.find(requestId)).toMatchObject({
			schedule: saved.id,
			by: "ada",
			state: "waiting",
		});
		expect(h.turns).toEqual([]);
		await h.tick();
		expect(check.calls).toMatchObject([{ tier: "admin" }]);
		expect(h.turns).toEqual([saved]);
		const after = await store.get(saved.id);
		expect(after?.nextRun).toEqual(saved.nextRun);
		expect(after && revisionOf(after)).toBe(revisionOf(saved));
		expect(after?.lastRun).toBeInstanceOf(Date);
		expect(after?.lastStatus).toBe("woken by precheck; ran");
		expect(await h.runs.find(requestId)).toMatchObject({
			state: "ended",
			why: "woken by precheck; ran",
		});
		await h.tick();
		expect(h.turns).toHaveLength(1);
		expect(await h.runs.find(id())).toBeUndefined();
	});

	test("a precheck that lets nobody wake, and a turn that fails, end the request with the schedule's status", async () => {
		const quiet = await make({ precheck: "sensor" });
		const broken = await make();
		const h = host({
			prechecks: fakePrechecks(fakePrecheck("sensor", { wake: false })),
			outcome: async () => ({ status: "failed", error: "no model" }),
		});
		for (const [schedule, status] of [
			[quiet, "skipped by precheck"],
			[broken, "failed: no model"],
		] as const) {
			const requestId = id();
			await h.runs.request(schedule.id, { requestId, by: "ada" });
			await h.tick();
			expect((await store.get(schedule.id))?.lastStatus).toBe(status);
			expect(await h.runs.find(requestId)).toMatchObject({
				state: "ended",
				why: status,
			});
		}
	});

	test("the same request gets the first answer again, after its run and from a host started since", async () => {
		const h = host();
		const again = host({ sql: other });
		const saved = await make();
		const paused = await make();
		await store.update(paused.channel, paused.id, { paused: true });
		const yes = { requestId: id(), by: "ada" };
		const no = { requestId: id(), by: "ada" };
		expect(
			await Promise.all([
				h.runs.request(saved.id, yes),
				again.runs.request(saved.id, yes),
			]),
		).toEqual([{ ok: true }, { ok: true }]);
		const refused = { ok: false, refused: "paused" } as const;
		expect(await h.runs.request(paused.id, no)).toEqual(refused);
		await h.tick();
		await store.remove(saved.id);
		await store.update(paused.channel, paused.id, { paused: false });
		expect(await again.runs.request(saved.id, yes)).toEqual({ ok: true });
		expect(await again.runs.request(paused.id, no)).toEqual(refused);
		await again.tick();
		expect([h.turns.length, again.turns.length]).toEqual([1, 0]);
	});

	test("a request id serves one schedule and one person", async () => {
		const h = host();
		const [one, two] = [await make(), await make()];
		const requestId = id();
		await h.runs.request(one.id, { requestId, by: "ada" });
		const reused = { ok: false, refused: "reused" } as const;
		expect(await h.runs.request(two.id, { requestId, by: "ada" })).toEqual(
			reused,
		);
		expect(await h.runs.request(one.id, { requestId, by: "ben" })).toEqual(
			reused,
		);
		await h.tick();
		expect(h.turns.map((turn) => turn.id)).toEqual([one.id]);
		// Two at once, for different schedules: one of them has it.
		const both = id();
		const answers = await Promise.all(
			[one, two].map((s) =>
				h.runs.request(s.id, { requestId: both, by: "ada" }),
			),
		);
		expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
		expect(answers).toContainEqual(reused);
		for (const bad of ["", "a b", "x".repeat(129)])
			await expect(
				h.runs.request(one.id, { requestId: bad, by: "ada" }),
			).rejects.toThrow("request id");
	});

	test("a paused, one-time or missing schedule is refused with its code, and nothing runs", async () => {
		const h = host();
		const paused = await make();
		await store.update(paused.channel, paused.id, { paused: true });
		const once = await make({
			recurrence: { kind: "once", date: "2030-01-01", time: "08:00" },
		});
		const gone = await make();
		await store.remove(gone.id);
		for (const [schedule, refused] of [
			[paused, "paused"],
			[once, "once"],
			[gone, "gone"],
		] as const) {
			const requestId = id();
			expect(
				await h.runs.request(schedule.id, { requestId, by: "ada" }),
			).toEqual({ ok: false, refused });
			expect(await h.runs.find(requestId)).toMatchObject({
				state: "refused",
				why: refused,
			});
		}
		await h.tick();
		expect(h.turns).toEqual([]);
	});

	test("a task conversation that takes no run is refused as closed; a room is left to the run itself", async () => {
		const h = host({ runsAs: async () => ({ skipped: "archived" }) });
		const task = await make({ channel: taskChannel(id()) });
		const room = await make();
		const ask = (schedule: Schedule, from = h) =>
			from.runs.request(schedule.id, { requestId: id(), by: "ada" });
		expect(await ask(task)).toEqual({ ok: false, refused: "closed" });
		// A room's claim may take only a run that the scheduler has bound to its approvals.
		expect(await ask(room)).toEqual({ ok: true });
		const unsure = host({
			runsAs: async () => {
				throw new Error("no identity service");
			},
		});
		expect(await ask(task, unsure)).toEqual({ ok: true });
	});

	test("a schedule that is running or already asked for is refused, whichever host has it", async () => {
		const turn = gate();
		const h = host({ outcome: turn.outcome });
		const peer = host({ sql: other });
		const saved = await make();
		const ask = (from: typeof h) =>
			from.runs.request(saved.id, { requestId: id(), by: "ada" });
		const refused = (code: "asked" | "running") =>
			({ ok: false, refused: code }) as const;
		expect(await ask(h)).toEqual({ ok: true });
		expect(await ask(h)).toEqual(refused("asked"));
		expect(await ask(peer)).toEqual(refused("asked"));
		await h.scheduler.tick();
		await turn.started;
		expect(await ask(h)).toEqual(refused("running"));
		expect(await ask(peer)).toEqual(refused("running"));
		turn.end();
		await h.scheduler.idle();
		// The same of an ordinary run.
		const ordinary = gate();
		const second = host({ outcome: ordinary.outcome });
		await due(saved);
		await second.scheduler.tick();
		await ordinary.started;
		expect(await ask(peer)).toEqual(refused("running"));
		ordinary.end();
		await second.scheduler.idle();
		expect(await ask(peer)).toEqual({ ok: true });
	});

	test("one paused, cancelled or made one-time before the tick does not run, and its request says why", async () => {
		const h = host();
		const changes = {
			paused: (s: Schedule) => store.update(s.channel, s.id, { paused: true }),
			gone: (s: Schedule) => store.remove(s.id),
			once: (s: Schedule) =>
				store.update(s.channel, s.id, {
					recurrence: { kind: "once", date: "2030-01-01", time: "08:00" },
				}),
		};
		for (const [why, change] of Object.entries(changes)) {
			const saved = await make();
			const requestId = id();
			await h.runs.request(saved.id, { requestId, by: "ada" });
			await change(saved);
			await h.tick();
			expect(await h.runs.find(requestId)).toMatchObject({
				state: "dropped",
				why,
			});
			await store.update(saved.channel, saved.id, { paused: false });
			await h.tick();
		}
		expect(h.turns).toEqual([]);
		// One that was only edited runs as it is now.
		const saved = await make();
		await h.runs.request(saved.id, { requestId: id(), by: "ada" });
		await store.update(saved.channel, saved.id, { prompt: "Read them twice." });
		await h.tick();
		expect(h.turns).toMatchObject([{ prompt: "Read them twice." }]);
	});

	test("a pause between the tick's look and its claim leaves nothing running, and is told", async () => {
		const saved = await make();
		const requestId = id();
		const h = host({
			store: {
				due: (now) => store.due(now),
				recordStatus: (n, status) => store.recordStatus(n, status),
				get: (n) => store.get(n),
				claim: async (...args) => {
					await store.update(saved.channel, saved.id, { paused: true });
					return store.claim(...args);
				},
			},
		});
		await h.runs.request(saved.id, { requestId, by: "ada" });
		await h.tick();
		expect(await h.runs.find(requestId)).toMatchObject({ state: "waiting" });
		await h.tick();
		expect(await h.runs.find(requestId)).toMatchObject({
			state: "dropped",
			why: "paused",
		});
		expect(h.turns).toEqual([]);
	});

	test("a request no tick took in ten minutes is dropped, never run late", async () => {
		const h = host();
		const [old, fresh] = [await make(), await make()];
		const requestId = id();
		await h.runs.request(old.id, { requestId, by: "ada" });
		await h.runs.request(fresh.id, { requestId: id(), by: "ada" });
		const age = (minutes: number, schedule: Schedule) =>
			db.sql`UPDATE schedule_runs SET asked_at = now() - ${`${minutes} minutes`}::interval WHERE schedule_id = ${schedule.id}`;
		await age(10, old);
		await age(9, fresh);
		// It stands in no one's way any more, even before a tick has dropped it.
		expect(
			await h.runs.request(old.id, { requestId: id(), by: "ada" }),
		).toEqual({ ok: true });
		await db.sql`DELETE FROM schedule_runs WHERE schedule_id = ${old.id} AND request_id <> ${requestId}`;
		await h.tick();
		expect(h.turns.map((turn) => turn.id)).toEqual([fresh.id]);
		expect(await h.runs.find(requestId)).toMatchObject({
			state: "dropped",
			why: "late",
		});
	});

	test("a host that stops takes no request; the next one does", async () => {
		const h = host({ draining: () => true });
		const saved = await make();
		await h.runs.request(saved.id, { requestId: id(), by: "ada" });
		await h.tick();
		expect(h.turns).toEqual([]);
		const next = host({ sql: other });
		await next.tick();
		expect(next.turns).toHaveLength(1);
	});

	test("two hosts run one request once", async () => {
		const hosts = [host(), host({ sql: other })];
		for (let round = 0; round < 10; round++) {
			const saved = await make();
			await hosts[0]?.runs.request(saved.id, { requestId: id(), by: "ada" });
			await Promise.all(hosts.map((h) => h.tick()));
			expect(
				hosts.flatMap((h) => h.turns).filter((turn) => turn.id === saved.id),
			).toHaveLength(1);
		}
	});

	test("a due time that falls together with a request gives one run for each, one after the other", async () => {
		const turn = gate();
		let first = true;
		const h = host({
			outcome: async () => {
				if (!first) return { status: "ran" };
				first = false;
				return turn.outcome();
			},
		});
		const saved = await make();
		await h.runs.request(saved.id, { requestId: id(), by: "ada" });
		await due(saved);
		await h.scheduler.tick();
		await turn.started;
		const moved = (await store.get(saved.id))?.nextRun;
		expect(moved?.getTime()).toBeGreaterThan(Date.now());
		await h.scheduler.tick();
		expect(h.turns).toHaveLength(1);
		turn.end();
		await h.tick();
		await h.tick();
		expect(h.turns).toHaveLength(2);
		expect(h.state.most).toBe(1);
		expect((await store.get(saved.id))?.nextRun).toEqual(moved);
	});

	test("a due time that comes while a requested run goes waits for its end, on every host", async () => {
		const turn = gate();
		const h = host({ outcome: turn.outcome });
		const peer = host({ sql: other });
		const saved = await make();
		await h.runs.request(saved.id, { requestId: id(), by: "ada" });
		await h.scheduler.tick();
		await turn.started;
		await due(saved);
		await h.scheduler.tick();
		await peer.tick();
		expect([h.turns.length, peer.turns.length]).toEqual([1, 0]);
		expect(await store.due(new Date())).toHaveLength(1);
		turn.end();
		await h.scheduler.idle();
		await peer.tick();
		await h.tick();
		expect([h.turns.length, peer.turns.length]).toEqual([1, 1]);
		expect(await store.due(new Date())).toEqual([]);
	});

	test("a run whose host went away is never sent again, and stands in the way for two minutes at most", async () => {
		// Its process is gone: nobody says any more that the run goes on.
		const saved = await make();
		const requestId = id();
		const gone = host({ outcome: () => new Promise(() => {}) });
		await gone.runs.request(saved.id, { requestId, by: "ada" });
		await gone.scheduler.tick();
		const peer = host({ sql: other });
		const ask = () =>
			peer.runs.request(saved.id, { requestId: id(), by: "ada" });
		await due(saved);
		await peer.tick();
		expect(peer.turns).toEqual([]);
		expect(await ask()).toEqual({ ok: false, refused: "running" });
		await db.sql`UPDATE schedule_runs SET seen_at = now() - interval '2 minutes' WHERE request_id = ${requestId}`;
		await peer.tick();
		await peer.tick();
		// The due time's own run, and none for the request.
		expect(peer.turns).toHaveLength(1);
		expect(await peer.runs.find(requestId)).toMatchObject({
			state: "ended",
			why: "lost",
		});
		expect(await ask()).toEqual({ ok: true });
	});

	test("what is kept of an ordinary run goes with it", async () => {
		const h = host();
		await due(await make());
		await h.tick();
		expect(h.turns).toHaveLength(1);
		expect(await db.sql`SELECT * FROM schedule_runs`).toHaveLength(0);
	});

	test("due schedules run although their runs cannot be written down", async () => {
		const broken = new SQL(db.url, { max: 1 });
		await broken.close();
		const h = host({ sql: broken });
		await due(await make());
		await h.tick();
		expect(h.turns).toHaveLength(1);
	});
});
