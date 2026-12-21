import { afterEach, beforeEach, expect, test } from "bun:test";
import type { TransactionSQL } from "bun";
import { Type } from "typebox";
import Value from "typebox/value";
import type {
	ChannelClaim,
	ScheduledOutcome,
} from "../../contract/channels.ts";
import { silentLogger } from "../../kernel/log.ts";
import type {
	ManagedApprovals,
	ManagedCall,
	ManagedOccasion,
} from "../../plugin-api/managed-approvals.ts";
import { ChannelQueue } from "../../routing/channel-queue.ts";
import { ChannelRouter } from "../../routing/channel-router.ts";
import { approvalOperationsMigration } from "../../runtime/approval-migration.ts";
import { ApprovalOperationStore } from "../../runtime/approval-operation-store.ts";
import type { Binding } from "../../runtime/approval-record.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { describeDb } from "../../testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../../testing/fixture-database.ts";
import { useTestLocale } from "../../testing/locale.ts";
import { requester, required } from "../../testing/managed-fixture.ts";
import { PgScheduleStore } from "./schedule-store.ts";
import { Scheduler } from "./scheduler.ts";

const day = 86_400_000;
const start = Date.parse("2025-05-01T08:00:00Z");
const logger = silentLogger();
type Verify = Parameters<ManagedApprovals["occasion"]>[1];
interface Payload {
	call: { occasion: ManagedOccasion };
}
const schema = Type.Object({
	call: Type.Object({
		occasion: Type.Object({
			kind: Type.Literal("schedule"),
			proof: Type.String(),
		}),
	}),
});
const ledger = new ApprovalOperationStore<Payload>({
	name: "test",
	version: 1,
	accepts: (value): value is Payload => Value.Check(schema, value),
});
const actor = { identity: requester.id, principalId: requester.principalId };
const request = () => ({ actor, requestId: crypto.randomUUID() });
const allow = async () => true;
let db: ScratchDatabase;

async function harness() {
	const store = await PgScheduleStore.attach(db.sql);
	let verify: Verify;
	const state = {
		now: start,
		work: async (): Promise<ScheduledOutcome> => ({ status: "ran" }),
	};
	const calls: ManagedCall[] = [];
	const claim: ChannelClaim = {
		name: "desk",
		priority: 1,
		owns: () => true,
		admit: () => undefined,
		startFresh: async () => "desk",
		background: async () => {
			throw new Error("unbound delivery");
		},
		backgroundWithApproval: async ({ channel, turnId, speaker, approval }) => {
			calls.push({
				turnId,
				speaker,
				channel,
				session: channel,
				occasion: approval.occasion,
				proof: approval.proof,
				occurrence: crypto.randomUUID(),
				kind: "owner",
				conversation: {
					visibility: "private",
					principalId: speaker.principalId,
				},
				selection: { id: "check", tools: [], groups: [] },
				tool: "check",
				input: {},
			});
			return state.work();
		},
	};
	const principals = { speakerFor: async () => requester };
	const conversations = new ChannelRouter({
		claims: [claim],
		principals,
		logger,
		queue: new ChannelQueue(),
		targets: () => PERSONAL_TARGET,
	});
	function boot() {
		return new Scheduler({
			store,
			logger,
			now: () => new Date(state.now),
			runner: {
				runsAs: async () => ({ speaker: requester }),
				runScheduled: async () => {
					throw new Error("unbound delivery");
				},
			},
			approvals: {
				store,
				principals,
				conversations,
				principalOf: async () => requester.principalId,
				api: {
					occasion: (_, check) => {
						verify = check;
					},
				},
				surfaces: {
					approvals: () => ({
						proof: "desk",
						producer: {
							begin() {
								throw new Error("no live turns");
							},
						},
					}),
				},
			},
		});
	}
	const scheduler = boot();
	async function due() {
		return store.create({
			channel: "desk:example",
			target: "owner",
			title: "daily",
			prompt: "check",
			createdById: requester.id,
			createdByName: requester.name,
			createdTier: requester.tier,
			nextRun: new Date(state.now),
			recurrence: { kind: "once", date: "2025-05-01", time: "08:00" },
		});
	}
	async function tick(host = scheduler) {
		await host.tick();
		await host.idle();
	}
	const check = async (tx: TransactionSQL, purpose: Parameters<Verify>[2]) =>
		(await verify(tx, required(calls[0]), purpose))?.current() === true;
	async function publish(tx: TransactionSQL) {
		const call = required(calls[0]);
		const heldAt = Date.now();
		const binding: Binding<Payload> = {
			origin: {
				channel: call.channel,
				turn: call.turnId,
				presenter: "desk",
				requester: actor.principalId,
				speaker: actor.identity,
			},
			scope: { id: call.channel, generation: "one" },
			target: { id: "desk", generation: "one" },
			audience: { policy: "desk", speakerOnly: true, approverIds: null },
			heldAt,
			expiresAt: heldAt + 60_000,
			payload: { call: { occasion: required(call.occasion) } },
		};
		return required(
			await ledger.publish(tx, binding, (t) => check(t, "publish")),
		);
	}
	const proof = () => required(calls[0]?.occasion?.proof);
	return {
		state,
		store,
		calls,
		proof,
		boot,
		scheduler,
		due,
		tick,
		check,
		publish,
	};
}

async function proofs() {
	const rows: { id: string }[] =
		await db.sql`SELECT id FROM schedule_occurrences ORDER BY id`;
	return rows.map(({ id }) => id);
}

describeDb("retaining scheduled occurrence evidence", () => {
	beforeEach(async () => {
		useTestLocale({ timeZone: "UTC" });
		db = await scratchDatabase();
		for (const migration of PgScheduleStore.migrations())
			await migration.up(db.sql);
		await approvalOperationsMigration.up(db.sql);
	});
	afterEach(async () => {
		await db.drop();
		useTestLocale();
	});

	test("a long turn survives another host's sweep, then gets 30 full days from return, not firing", async () => {
		const h = await harness();
		const entered = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<ScheduledOutcome>();
		h.state.work = () => {
			entered.resolve();
			return finish.promise;
		};
		await h.due();
		await h.scheduler.tick();
		try {
			await entered.promise;
			h.state.now += 61 * day;
			await h.tick(h.boot());
			expect(await proofs()).toEqual([h.proof()]);
		} finally {
			finish.resolve({ status: "ran" });
			await h.scheduler.idle();
		}
		await h.scheduler.stop();
		const restarted = h.boot();
		h.state.now += 30 * day - 1;
		await h.tick(restarted);
		expect(await proofs()).toHaveLength(1);
		h.state.now++;
		await h.tick(restarted);
		expect(await proofs()).toHaveLength(0);
		expect(h.calls).toHaveLength(1);
	});

	test("staggered completions age independently across restarts and clock jumps", async () => {
		const h = await harness();
		let seed = 492;
		const due = [];
		for (let i = 0; i < 12; i++) {
			seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
			h.state.now += seed % day;
			await h.due();
			await h.tick();
			due.push({
				id: required(h.calls[i]?.occasion?.proof),
				at: h.state.now + 30 * day,
			});
		}
		const future = await h.due();
		const saved = await h.store.update(future.channel, future.id, {
			nextRun: new Date(start + 900 * day),
		});
		for (const { at } of due) {
			for (const delta of [-1, 0, -day]) {
				h.state.now = at + delta;
				await h.tick(h.boot());
				const expected = due.filter(
					(item) => item.at > at || (delta === -1 && item.at === at),
				);
				expect(await proofs()).toEqual(expected.map(({ id }) => id).sort());
			}
		}
		expect(await h.store.get(future.id)).toEqual(required(saved));
	});

	test("a skip leaves no occasion, an explicit failure ages out; a missing result never does", async () => {
		const h = await harness();
		h.state.work = async () => ({ status: "skipped", reason: "no delivery" });
		await h.due();
		await h.tick();
		expect(await proofs()).toEqual([]);
		h.state.work = async () => ({ status: "failed", error: "delivery failed" });
		await h.due();
		await h.tick();
		expect(await proofs()).toHaveLength(1);
		// A pre-retention row and a crash both lack evidence of completion.
		await db.sql`INSERT INTO schedule_occurrences SELECT gen_random_uuid(),schedule_id,definition_id,due,fired,consumed,
			${"a".repeat(64)},origin,finding FROM schedule_occurrences`;
		const prior = (await proofs()).find(
			(id) => id !== h.calls[1]?.occasion?.proof,
		);
		h.state.now += 365 * day;
		await h.tick(h.boot());
		expect(await proofs()).toEqual([required(prior)]);
	});

	test("an in-flight publication locks its proof; after commit all siblings keep their receipts on restart", async () => {
		const h = await harness();
		await h.due();
		await h.tick();
		const first = await db.sql.begin(async (tx) => {
			const op = await h.publish(tx);
			h.state.now += 40 * day;
			await h.tick(h.boot());
			expect(await proofs()).toHaveLength(1);
			return op;
		});
		const second = await db.sql.begin(h.publish);
		await db.sql.begin((tx) =>
			ledger.decide(tx, first.key, { ...request(), choice: "decline" }, allow),
		);
		await h.due();
		await h.tick();
		h.state.now += 30 * day;
		await h.tick(h.boot());
		expect(await proofs()).toEqual([h.proof()]);
		expect(await db.sql.begin((tx) => h.check(tx, "stop"))).toBe(true);
		const stopped = await db.sql.begin((tx) =>
			ledger.stop(tx, second.key, request(), allow),
		);
		expect(stopped?.current.phase).toBe("cancelled");
		const history =
			await db.sql`SELECT * FROM approval_operations ORDER BY ref`;
		h.state.now += 365 * day;
		await h.tick(h.boot());
		expect(await db.sql.begin((tx) => h.check(tx, "receipt"))).toBe(true);
		expect(
			await db.sql`SELECT * FROM approval_operations ORDER BY ref`,
		).toEqual(history);
	});

	test("unreadable operation data pins its proof without blocking unrelated cleanup", async () => {
		const h = await harness();
		await h.due();
		await h.tick();
		const { key } = await db.sql.begin(h.publish);
		await db.sql`UPDATE approval_operations SET binding=binding || '!' WHERE ref=${key.ref}`;
		await h.due();
		await h.tick();
		h.state.now += 30 * day;
		await h.tick(h.boot());
		expect(await proofs()).toEqual([h.proof()]);
	});

	test("a late skip cannot orphan an operation that already committed", async () => {
		const h = await harness();
		h.state.work = async () => {
			await db.sql.begin(h.publish);
			return { status: "skipped", reason: "delivery interrupted" };
		};
		await h.due();
		await h.tick();
		expect(await db.sql`SELECT ref FROM approval_operations`).toHaveLength(1);
		expect(await db.sql.begin((tx) => h.check(tx, "stop"))).toBe(true);
	});

	test("a running invocation and an unknown outcome remain verifiable regardless of age", async () => {
		const h = await harness();
		await h.due();
		await h.tick();
		const { key } = await db.sql.begin(h.publish);
		const approved = await db.sql.begin((tx) =>
			ledger.decide(tx, key, { ...request(), choice: "approve" }, allow),
		);
		const ticket = required(approved?.ticket);
		expect(
			await ledger.claim(ticket, (work) => db.sql.begin(work), allow),
		).toBe(true);
		h.state.now += 365 * day;
		await h.tick(h.boot());
		expect(await db.sql.begin((tx) => h.check(tx, "control"))).toBe(true);
		expect(
			await db.sql.begin((tx) =>
				ledger.finish(tx, key, ticket.invocationId, "unknown"),
			),
		).toBe(true);
		h.state.now += 365 * day;
		await h.tick(h.boot());
		expect(await db.sql.begin((tx) => h.check(tx, "receipt"))).toBe(true);
	});

	test("a large ledger is checked in pages; publication behind the cursor survives a restart", async () => {
		const h = await harness();
		await h.due();
		await h.tick();
		await db.sql`INSERT INTO schedule_occurrences SELECT gen_random_uuid(),schedule_id,definition_id,due,fired,consumed,
			snapshot,origin,finding FROM schedule_occurrences CROSS JOIN generate_series(1,127)`;
		const pinned = (await proofs())
			.filter((id) => id !== h.proof())
			.slice(0, 120);
		// Put the 120 dependencies last. Every real version-4 ref sorts before
		// these fixture refs, including the publication between two pages.
		await db.sql`INSERT INTO approval_operations (ref,generation,control_id,source,source_version,scope_id,binding,expires_at)
			SELECT ('ffffffff-ffff-ffff-ffff-' || lpad(i::text,12,'0'))::uuid, gen_random_uuid(), gen_random_uuid(), 'test',1,'desk:example',
				json_build_object('payload',json_build_object('call',json_build_object('occasion',
					json_build_object('kind','schedule','proof', CASE WHEN i>5000 THEN ${JSON.stringify(pinned)}::text::json ->> (i-5001) ELSE gen_random_uuid()::text END)),
					'message', (SELECT string_agg(md5((g+i)::text), '') FROM generate_series(1,100) g)))::text,now() - interval '90 days'
			FROM generate_series(1,5120) AS i`;
		const linked: { id: string }[] =
			await db.sql`SELECT s.id FROM schedule_occurrences s
			JOIN approval_operations op ON op.binding::json #>> '{payload,call,occasion,proof}'=s.id::text ORDER BY s.id`;
		expect(linked.map(({ id }) => id)).toEqual(pinned);
		// A skipped turn that never reached publication must lose its proof
		// immediately, even with many pages of unrelated ledger history.
		h.state.work = async () => ({ status: "skipped", reason: "no delivery" });
		await h.due();
		await h.tick();
		expect(await proofs()).not.toContain(required(h.calls[1]?.occasion?.proof));
		h.state.now += 30 * day;
		const progress = () =>
			db.sql`SELECT snapshot FROM schedule_occurrences WHERE id=${h.proof()}`;
		const initial = await progress();
		await h.tick(h.boot());
		expect(await proofs()).toHaveLength(128);
		expect(await progress()).not.toEqual(initial);
		const op = await db.sql.begin(h.publish);
		expect(op.key.ref < "ffffffff-ffff-ffff-ffff-000000000001").toBe(true);
		// Fresh hosts cannot depend on a private or in-memory completion cursor.
		for (let i = 0; i < 25; i++) await h.tick(h.boot());
		expect(await proofs()).toEqual([...pinned, h.proof()].sort());
		expect(await db.sql.begin((tx) => h.check(tx, "receipt"))).toBe(true);
	});

	test("sweeps make bounded progress past a reader, and retry its proof after release", async () => {
		const h = await harness();
		await h.due();
		await h.tick();
		await db.sql`INSERT INTO schedule_occurrences SELECT gen_random_uuid(),schedule_id,definition_id,due,fired,consumed,
			snapshot,origin,finding FROM schedule_occurrences CROSS JOIN generate_series(1,300)`;
		h.state.now += 30 * day;
		await db.sql.begin(async (tx) => {
			expect(await h.check(tx, "receipt")).toBe(true);
			await h.tick();
			const left = await proofs();
			expect(left.length).toBeLessThan(301);
			expect(left.length).toBeGreaterThan(1);
			for (let i = 0; i < 5; i++) await h.tick();
			expect(await proofs()).toEqual([h.proof()]);
		});
		await Promise.all([h.tick(), h.tick(h.boot())]);
		expect(await proofs()).toHaveLength(0);
	});
});
