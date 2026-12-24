import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import type { BackgroundTurn, ChannelClaim } from "../../contract/channels.ts";
import type { SurfaceApprovalInput } from "../../contract/surface.ts";
import { IdentityError } from "../../domain/errors.ts";
import type { Speaker, Tier } from "../../identity/speakers.ts";
import { silentLogger } from "../../kernel/log.ts";
import type {
	ManagedApprovals,
	ManagedCall,
} from "../../plugin-api/managed-approvals.ts";
import { ChannelQueue } from "../../routing/channel-queue.ts";
import { ChannelRouter } from "../../routing/channel-router.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { describeDb } from "../../testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../../testing/fixture-database.ts";
import { useTestLocale } from "../../testing/locale.ts";
import { required } from "../../testing/managed-fixture.ts";
import { fakePrechecks, fakeScriptRunner } from "../../testing/prechecks.ts";
import { ConversationBackgroundTurns } from "../background/background-turns.ts";
import { PgScheduleRuns, scheduleRunsMigration } from "./schedule-run-now.ts";
import { type NewSchedule, PgScheduleStore } from "./schedule-store.ts";
import { Scheduler } from "./scheduler.ts";

const due = new Date("2025-06-01T08:00:00Z");
const day = 86400000;
let db: ScratchDatabase;
let store: PgScheduleStore;
const logger = silentLogger();
function data(once = true): NewSchedule {
	return {
		channel: "desk:example",
		target: "owner",
		title: "task",
		prompt: "check",
		createdById: "legacy",
		createdByName: "Ada",
		createdTier: "owner",
		nextRun: due,
		recurrence: once
			? { kind: "once", date: "2025-06-01", time: "08:00" }
			: { kind: "every", time: "08:00", everyDays: 1, startDate: "2025-06-01" },
		precheck: "sample",
	};
}
type Verify = Parameters<ManagedApprovals["occasion"]>[1];
function harness(unsupported = false) {
	const checks: BackgroundTurn[] = [],
		entries: BackgroundTurn[] = [],
		plain: BackgroundTurn[] = [];
	const origins: SurfaceApprovalInput[] = [],
		work: [string, Tier][] = [];
	const state = {
		now: new Date(+due + 12345),
		principal: "ada",
		tier: "owner" as Tier,
		enabled: true,
		eligible: true,
		direct: false,
		valid: true,
		noValidator: false,
		throws: false,
		skip: false,
		supported: !unsupported,
		atCheck: () => {},
		atEntry: async () => {},
		recover: () => {},
	};
	const claim: ChannelClaim = {
		name: "desk",
		priority: 1,
		owns: () => true,
		admit: () => undefined,
		startFresh: async () => "desk",
		backgroundRefusal(turn) {
			checks.push(turn);
			return state.eligible ? undefined : "denied";
		},
		background: async (turn) => {
			plain.push(turn);
			return { status: "ran" };
		},
		get backgroundWithApproval() {
			return state.supported
				? async (turn: BackgroundTurn) => {
						entries.push(turn);
						await state.atEntry();
						return { status: "ran" } as const;
					}
				: undefined;
		},
	};
	const principals = {
		async speakerFor(id: string): Promise<Speaker> {
			if (!state.enabled) throw new IdentityError("inactive");
			return { id, principalId: id, name: "Ada", tier: state.tier };
		},
	};
	const principalOf = async () => state.principal;
	const queue = new ChannelQueue();
	const conversations = new ChannelRouter({
		claims: [claim],
		principals,
		queue,
		logger,
		targets: (n) => (n === "owner" ? PERSONAL_TARGET : undefined),
		surfaces: {
			of: () => ({
				surface: "desk",
				start: async () => {},
				sendReply: async () => {},
				recoverFresh: async () => state.recover(),
			}),
		},
	});
	const runner = new ConversationBackgroundTurns({
		conversations,
		principalOf,
		logger,
		system: { id: "system", name: "Host" },
	});
	let verify: Verify | undefined;
	const producer = {
		begin: () => {
			throw new Error("only a real turn may issue a decision");
		},
	};
	const approvals = {
		store,
		conversations,
		principals,
		principalOf,
		api: {
			occasion: (kind: string, v: Verify) => {
				expect(kind).toBe("schedule");
				verify = v;
			},
		},
		surfaces: {
			approvals: (input: SurfaceApprovalInput) => {
				origins.push(input);
				return {
					producer,
					proof: "personal",
					...(state.direct ? { originalReply: true as const } : {}),
					...(state.noValidator
						? {}
						: {
								validateSchedule: async () => {
									if (state.throws) throw new Error("not available");
									return state.valid;
								},
							}),
				};
			},
		},
	};
	const prechecks = fakePrechecks({
		name: "sample",
		description: "no effects",
		run: ({ firedAt, tier }) => {
			work.push([firedAt.toISOString(), tier]);
			state.atCheck();
			return state.skip
				? { wake: false }
				: { wake: true, context: "only-this-finding" };
		},
	});
	const notices: string[] = [];
	const options = {
		directChannels: {
			notify: async (_origin: string, id: string) => {
				notices.push(id);
				return true;
			},
		},
		holds: () => () => undefined,
		store,
		logger,
		runner,
		approvals,
		prechecks,
		now: () => state.now,
	};
	const { sql } = db;
	const runs = new PgScheduleRuns({ sql, store, logger });
	const scheduler = new Scheduler({ ...options, runs });
	let witness: Awaited<ReturnType<Verify>>;
	return {
		conversations,
		prechecks,
		notices,
		current: () => witness?.current(),
		restart: () => new Scheduler(options),
		state,
		queue,
		entries,
		checks,
		work,
		origins,
		plain,
		producer,
		runner,
		runs,
		scheduler,
		async tick() {
			await scheduler.tick();
			await scheduler.idle();
		},
		async verify(
			index: number,
			purpose: Parameters<Verify>[2],
			change: Partial<ManagedCall> = {},
		) {
			const turn = entries[index];
			if (!turn || !verify) return false;
			const call: ManagedCall = {
				channel: turn.channel,
				session: turn.channel,
				turnId: turn.turnId,
				speaker: required(turn.speaker),
				occasion: turn.approval?.occasion,
				proof: required(turn.approval).proof,
				occurrence: crypto.randomUUID(),
				kind: "owner",
				conversation: { visibility: "private", principalId: "ada" },
				selection: { id: "local", tools: ["write"], groups: [] },
				tool: "write",
				input: {},
				...change,
			};
			const check = verify;
			return db.sql.begin(async (tx) => {
				witness = await check(tx, call, purpose);
				return witness?.current() === true;
			});
		},
	};
}

describeDb("a decision for one actual scheduled occurrence", () => {
	beforeAll(async () => {
		useTestLocale({ timeZone: "UTC" });
		db = await scratchDatabase();
		for (const migration of [
			...PgScheduleStore.migrations(),
			scheduleRunsMigration,
		])
			await migration.up(db.sql);
		store = await PgScheduleStore.attach(db.sql);
	});
	afterAll(async () => {
		await db.drop();
		useTestLocale();
	});
	test("a stale due row cannot consume its edited replacement, even after a change back", async () => {
		const original = await store.create(data());
		await store.update(original.channel, original.id, { prompt: "other" });
		await store.update(original.channel, original.id, {
			prompt: original.prompt,
		});
		expect(await store.claim(original, undefined, due)).toBe(false);
		await store.remove(original.id);
	});
	test("one-shot: same clock, creator, source and proof before work and at dispatch, never replayed", async () => {
		const h = harness();
		h.state.direct = true;
		const row = await store.create(data());
		await h.tick();
		await h.tick();
		expect(await store.get(row.id)).toBeUndefined();
		expect(h.work).toEqual([[h.state.now.toISOString(), "owner"]]);
		expect(h.checks[0]?.turnId).toBe(h.checks.at(-1)?.turnId);
		expect(h.entries).toHaveLength(1);
		expect(h.origins).toHaveLength(1);
		const turn = required(h.entries[0]);
		expect(turn.text).toContain("only-this-finding");
		expect(turn.approval).toBe(h.checks[0]?.approval);
		expect(turn.approval?.producer).toBe(h.producer);
		expect(turn.approval?.originalReply).toBe(true);
		expect(turn.approval?.occasion.kind).toBe("schedule");
		expect(h.plain).toHaveLength(0);
		for (const event of [
			"publish",
			"decide",
			"effect",
			"auto",
			"stop",
		] as const)
			expect(await h.verify(0, event)).toBe(true);
		for (const change of [
			{ turnId: "other" },
			{ proof: "other" },
			{ provenance: "handoff" as const },
			{ channel: "other:1" as const },
			{ speaker: { ...required(turn.speaker), tier: "member" as const } },
		])
			expect(await h.verify(0, "decide", change)).toBe(false);
		h.state.enabled = false;
		for (const event of ["read", "decide", "effect", "auto"] as const)
			expect(await h.verify(0, event)).toBe(false);
		expect(await h.verify(0, "stop")).toBe(true);
		expect(h.work).toHaveLength(1);
		expect(h.origins).toHaveLength(1);
	});
	test("a run asked for is bound to its approvals like a due one, and its next run stays", async () => {
		const h = harness();
		const nextRun = new Date(+h.state.now + day);
		const row = await store.create({ ...data(false), nextRun });
		const ask = { requestId: crypto.randomUUID(), by: "ada" };
		expect(await h.runs.request(row.id, ask)).toEqual({ ok: true });
		await h.tick();
		await h.tick();
		expect(h.work).toEqual([[h.state.now.toISOString(), "owner"]]);
		expect([h.entries.length, h.plain.length]).toEqual([1, 0]);
		expect(h.entries[0]?.approval?.occasion.kind).toBe("schedule");
		expect(await h.verify(0, "decide")).toBe(true);
		expect((await store.get(row.id))?.nextRun).toEqual(nextRun);
		// An edit takes the approval back, as for a due run.
		await store.update(row.channel, row.id, { prompt: "changed" });
		expect(await h.verify(0, "decide")).toBe(false);
		await store.remove(row.id);
	});
	test("each original reply keeps its own registration across later ticks, not edits", async () => {
		const h = harness();
		h.state.direct = true;
		const row = await store.create(data(false));
		try {
			await h.tick();
			h.state.now = new Date(+h.state.now + day);
			await h.tick();
			expect(h.entries).toHaveLength(2);
			h.state.throws = true; // No live destination lookups from a locked check.
			for (const i of [1, 0]) {
				const issued = required(h.entries[i]?.approval);
				for (const purpose of [
					"publish",
					"read",
					"decide",
					"auto",
					"dispatch",
					"effect",
				] as const) {
					const before = h.checks.length;
					expect(await h.verify(i, purpose)).toBe(true);
					expect(h.checks).toHaveLength(before + 1);
					const checked = required(h.checks.at(-1)?.approval);
					expect(checked.producer).toBe(issued.producer);
					expect(checked.validateSchedule).toBe(issued.validateSchedule);
					expect(checked.originalReply).toBe(true);
					expect(checked.occasion).toEqual(issued.occasion);
				}
			}
			expect(
				await h.verify(0, "effect", {
					occasion: h.entries[1]?.approval?.occasion,
				}),
			).toBe(false);
			expect(await h.verify(0, "effect")).toBe(true);
			await store.update(row.channel, row.id, { prompt: "changed" });
			expect(h.current()).toBe(false);
			expect(await h.verify(1, "decide")).toBe(false);
			expect(await h.verify(0, "stop")).toBe(true);
			expect(h.origins).toHaveLength(2);
			expect(h.plain).toHaveLength(0);
		} finally {
			await h.scheduler.stop();
			await store.remove(row.id);
		}
	});
	test("a refusal probe cannot dispatch the original reply again", async () => {
		const h = harness();
		h.state.direct = true;
		await store.create(data());
		try {
			await h.tick();
			expect(await h.verify(0, "decide")).toBe(true);
			const probe = required(h.checks.at(-1));
			expect((await h.conversations.background(probe)).status).toBe("skipped");
			expect(h.entries).toHaveLength(1);
			expect(h.plain).toHaveLength(0);
			expect(await h.verify(0, "effect")).toBe(true);
		} finally {
			await h.scheduler.stop();
		}
	});
	test("a stalled delivery cannot retain or revive an expired original reply", async () => {
		const h = harness();
		h.state.direct = true;
		const entered = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		h.state.atEntry = async () => {
			entered.resolve();
			await finish.promise;
		};
		await store.create(data());
		try {
			await h.scheduler.tick();
			await entered.promise;
			expect(await h.verify(0, "publish")).toBe(true);
			setSystemTime(new Date(Date.now() + day + 1));
			expect(h.current()).toBe(false);
			finish.resolve();
			await h.scheduler.idle();
			expect(await h.verify(0, "effect")).toBe(false);
			expect(await h.verify(0, "control")).toBe(true);
		} finally {
			finish.resolve();
			await h.scheduler.idle();
			setSystemTime();
			await h.scheduler.stop();
		}
	});
	test("settling an original reply cannot revive a proof that expired without a read", async () => {
		const h = harness();
		h.state.direct = true;
		h.state.atEntry = async () => {
			setSystemTime(new Date(Date.now() + day + 1));
		};
		await store.create(data());
		try {
			await h.tick();
			expect(h.entries[0]?.approval?.originalReply).toBe(true);
			expect(await h.verify(0, "effect")).toBe(false);
			expect(await h.verify(0, "control")).toBe(true);
		} finally {
			setSystemTime();
			await h.scheduler.stop();
		}
	});
	test("settling an original reply before expiry gives the proof a full day without limiting Stop", async () => {
		const h = harness();
		h.state.direct = true;
		const start = +h.state.now;
		const completion = start + day - 60_000;
		let published = false;
		h.state.atEntry = async () => {
			setSystemTime(new Date(completion - 60_000));
			published = await h.verify(0, "publish");
			setSystemTime(new Date(completion));
		};
		await store.create(data());
		try {
			setSystemTime(new Date(start));
			await h.tick();
			expect(published).toBe(true);
			setSystemTime(new Date(completion + day - 1));
			expect(await h.verify(0, "effect")).toBe(true);
			setSystemTime(new Date(completion + day));
			expect(await h.verify(0, "effect")).toBe(false);
			expect(await h.verify(0, "stop")).toBe(true);
		} finally {
			setSystemTime();
			await h.scheduler.stop();
		}
	});
	for (const loss of ["expiry", "shutdown", "restart"])
		test(`original reply after ${loss}: no spend even with a permissive claim; preserve controls`, async () => {
			const h = harness();
			h.state.direct = true;
			await store.create(data());
			try {
				await h.tick();
				expect(await h.verify(0, "effect")).toBe(true);
				if (loss === "restart") h.restart();
				else {
					if (loss === "expiry") setSystemTime(new Date(Date.now() + day + 1));
					else await h.scheduler.stop();
					expect(h.current()).toBe(false);
				}
				for (const event of [
					"read",
					"decide",
					"auto",
					"dispatch",
					"effect",
				] as const)
					expect(await h.verify(0, event)).toBe(false);
				for (const event of ["control", "stop", "receipt"] as const) {
					expect(await h.verify(0, event)).toBe(true);
					expect(await h.verify(0, event, { turnId: "different" })).toBe(false);
				}
				expect(h.origins).toHaveLength(1);
				expect(h.plain).toHaveLength(0);
			} finally {
				setSystemTime();
				await h.scheduler.stop();
			}
		});
	for (const mode of [
		"unsupported",
		"denied",
		"invalid-dm",
		"missing-dm",
		"throwing-dm",
		"inactive",
		"skip",
		"remap",
		"downgrade",
		"lost-claim",
		"recover-tier",
		"recover-remap",
		"recover-deny",
		"recover-dm",
		"recover-throw",
	])
		test(`${mode}: no unbound retry or mismatched delivery`, async () => {
			const h = harness(mode === "unsupported");
			const s = h.state;
			s.eligible = mode !== "denied";
			s.enabled = mode !== "inactive";
			s.direct = mode.endsWith("-dm") || mode === "recover-throw";
			s.noValidator = mode === "missing-dm";
			s.throws = mode === "throwing-dm";
			s.valid = mode !== "invalid-dm";
			s.skip = mode === "skip";
			s.atCheck = () => {
				if (mode === "remap") s.principal = "new";
				if (mode === "downgrade") s.tier = "member";
				if (mode === "lost-claim") s.supported = false;
			};
			s.recover = () => {
				if (mode === "recover-tier") s.tier = "member";
				if (mode === "recover-remap") s.principal = "new";
				if (mode === "recover-deny") s.eligible = false;
				if (mode === "recover-dm") s.valid = false;
				if (mode === "recover-throw") s.throws = true;
			};
			await store.create(data());
			await h.tick();
			await h.tick();
			expect(h.work.length).toBe(
				[
					"unsupported",
					"denied",
					"inactive",
					"invalid-dm",
					"missing-dm",
					"throwing-dm",
				].includes(mode)
					? 0
					: 1,
			);
			expect([...h.entries, ...h.plain]).toEqual([]);
			if (s.skip) expect(await h.verify(0, "auto")).toBe(false);
		});
	test("progress keeps the first proof, but swapping occurrences, editing back or deleting invalidates spend, not Stop", async () => {
		const h = harness();
		const row = await store.create(data(false));
		try {
			await h.tick();
			h.state.now = new Date(+h.state.now + day);
			await h.tick();
			expect(h.entries).toHaveLength(2);
			expect(h.work).toHaveLength(2);
			expect(h.entries[0]?.approval?.originalReply).toBeUndefined();
			expect(await h.verify(0, "decide")).toBe(true);
			expect(await h.verify(1, "decide")).toBe(true);
			expect(
				await h.verify(0, "effect", {
					occasion: h.entries[1]?.approval?.occasion,
				}),
			).toBe(false);
			h.state.principal = "new";
			expect(await h.verify(0, "effect")).toBe(false);
			h.state.principal = "ada";
			h.state.tier = "member";
			expect(await h.verify(1, "auto")).toBe(false);
			h.state.tier = "owner";
			h.state.eligible = false;
			expect(await h.verify(0, "decide")).toBe(false);
			h.state.eligible = true;
			await store.update(row.channel, row.id, { prompt: "changed" });
			await store.update(row.channel, row.id, { prompt: row.prompt });
			expect(await h.verify(0, "effect")).toBe(false);
			expect(await h.verify(1, "auto")).toBe(false);
			h.state.now = new Date(+h.state.now + day);
			await h.tick();
			expect(await h.verify(2, "effect")).toBe(true);
			await store.remove(row.id);
			expect(await h.verify(2, "decide")).toBe(false);
			expect(await h.verify(2, "stop")).toBe(true);
		} finally {
			await store.remove(row.id);
		}
	});
	for (const mode of ["dm", "stop", "remap", "edit", "pause"])
		test(`dispatch waiting for a busy channel rejects a late ${mode}`, async () => {
			const h = harness();
			h.state.direct = true;
			const row = await store.create(data(false));
			const blocked = Promise.withResolvers<void>();
			const started = Promise.withResolvers<void>();
			const wait = h.queue.run(row.channel, () => blocked.promise);
			let status: string | undefined;
			h.state.atCheck = () => started.resolve();
			try {
				await h.scheduler.tick();
				await started.promise;
				if (mode === "dm") h.state.valid = false;
				if (mode === "stop") await h.scheduler.stop();
				if (mode === "remap") h.state.principal = "moved";
				if (mode === "edit")
					await store.update(row.channel, row.id, { title: "replacement" });
				if (mode === "pause")
					await store.update(row.channel, row.id, { paused: true });
			} finally {
				blocked.resolve();
				await wait;
				await h.scheduler.idle();
				status = (await store.get(row.id))?.lastStatus;
				await store.remove(row.id);
			}
			expect(h.work).toHaveLength(1);
			expect(h.origins).toHaveLength(1);
			expect([...h.entries, ...h.plain]).toEqual([]);
			const how = { edit: "changed", pause: "paused" }[mode];
			if (how)
				expect(status).toEndWith(
					`skipped: it was ${how} while this run waited`,
				);
		});
	for (const loss of ["none", "destination", "definition", "principal"]) {
		test(`managed precheck refusal rechecks the original route before a direct notice: ${loss}`, async () => {
			const f = harness();
			f.state.direct = true;
			const row = await store.create({
				...data(false),
				precheck: undefined,
				precheckScript:
					'export default ({mcp}) => mcp.call("desk","summary",{days:1})',
				precheckTools: [],
			});
			await db.sql`UPDATE schedules SET precheck_tools=NULL WHERE id=${row.id}`;
			let calls = 0;
			const runner = fakeScriptRunner(async (_, context) => {
				if (
					!context.scope ||
					(await context.scope.allow("desk", "summary", { days: 2 }))
				)
					calls++;
				if (loss === "destination") f.state.valid = false;
				if (loss === "definition")
					await store.update(row.channel, row.id, { prompt: "different" });
				if (loss === "principal") f.state.principal = "other";
				return { wake: true, context: "not used" };
			});
			f.prechecks.useScriptRunner({ ...runner, checksScope: true });
			await f.tick();
			await f.tick();
			expect(runner.calls).toHaveLength(1);
			expect([calls, f.entries.length, f.plain.length]).toEqual([0, 0, 0]);
			expect(f.notices).toEqual(loss === "none" ? ["ada"] : []);
			await f.scheduler.stop();
			await store.remove(row.id);
		});
	}
	test("text from a system report does not become a schedule origin", async () => {
		const h = harness();
		await h.runner.runErrorReport("desk:example", "schedule-1: approve");
		expect(h.origins).toHaveLength(0);
		expect(h.plain[0]?.approval).toBeUndefined();
		expect(h.entries).toHaveLength(0);
	});
});
