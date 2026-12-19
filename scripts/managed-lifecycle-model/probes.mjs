// Only loaded as a test by replay.mjs. No changes to the runtime under test.

import { describe, test } from "bun:test";
import { equal, ok, deepStrictEqual as same } from "node:assert/strict";
import { SQL } from "bun";
import { PendingConfirmationStore } from "./src/core/runtime/pending-confirmation-store.ts";
import { requireDatabase } from "./src/core/testing/database.ts";
import {
	managedFixture,
	press,
	required,
	sam,
	stop,
} from "./src/core/testing/managed-fixture.ts";

const strict = process.env.PROBE_STRICT === "yes";
const barrier = () => Promise.withResolvers();
equal(new URL(requireDatabase()).hostname, "127.0.0.1");
function verify(name, control, actual, broken, wanted) {
	const label = control ? "CONTROL" : strict ? "CHECK" : "COUNTEREXAMPLE";
	console.log(
		`${label} ${name}: ${JSON.stringify(actual)} wanted ${JSON.stringify(wanted)}`,
	);
	same(actual, control || strict ? wanted : broken, name);
}

// A separate observer-only pool never serves an application query. Inspect the
// backends *while* a real nested query is pending; elapsed time alone is not a
// resource proof. Only PostgreSQL's idle-in-transaction timeout can count red.
for (const scenario of ["direct", "sibling", "readers"]) {
	const capacity = scenario === "sibling" ? 4 : 3;
	for (const max of [2, capacity]) {
		describe(`${scenario} with ${max} pooled connections`, () => {
			const fixture = managedFixture(max);
			test("the host can complete its nested DB lookups", async () => {
				const f = await fixture();
				const [a, b] = await f.issue(2);
				const observer = new SQL(f.url, { max: 1 });
				const release = barrier();
				const occupied = f.queue.run(f.key, () => release.promise);
				let peer;
				try {
					equal(f.sql.options.max, max);
					for (const migration of PendingConfirmationStore.migrations())
						await migration.up(f.sql);
					const store = await PendingConfirmationStore.attach(f.sql);
					if (scenario === "sibling") {
						equal((await f.service().decide(sam, press(a))).phase, "queued");
						peer = f.peer();
					} else f.restart();
					const api = peer?.service ?? f.service();
					const pair = barrier();
					const transactions = new Map();
					f.state.check = async (event, tx) => {
						if (event.kind !== (scenario === "direct" ? "decide" : "read"))
							return;
						await tx.unsafe(
							"SET LOCAL idle_in_transaction_session_timeout='1400ms'",
						);
						const [txid] =
							await tx`SELECT pg_backend_pid() AS pid, transaction_timestamp()::text AS stamp`;
						transactions.set(txid.pid, txid.stamp);
						if (scenario === "readers") {
							if (transactions.size === 2) pair.resolve();
							// Encourage overlap, never require a second admission to run.
							await Promise.race([pair.promise, Bun.sleep(200)]);
						}
					};
					let snapshot,
						pending,
						inspections = 0,
						loads = 0;
					const reading = barrier();
					// Neither reader waits for the observer. Sample when both rows
					// reached session lookup, not while one is still acquiring its lock.
					const observe = () => {
						if (snapshot || !pending) return;
						const both = scenario === "readers" && max === 2 && !strict;
						if (both && inspections < 2) return;
						const load = pending,
							admitted = new Map(transactions);
						snapshot =
							observer`SELECT pid, xact_start::text AS stamp, state FROM pg_stat_activity
							WHERE datname=current_database() AND pid<>pg_backend_pid()`.then(
								(rows) => ({
									kind: load.kind,
									admitted,
									outstanding: pending === load,
									rows: Array.from(rows),
								}),
							);
					};
					if (scenario === "readers")
						f.state.conversation = () => {
							inspections++;
							observe();
						};
					const nested = async (kind, work) => {
						const query = work();
						if (kind === "held_actions") loads++;
						pending = { kind };
						reading.resolve();
						observe();
						try {
							return await query;
						} finally {
							pending = undefined;
						}
					};
					f.confirmations.load = (key) =>
						nested("held_actions", () => store.load(key));
					if (scenario === "sibling") {
						f.state.conversation = async () => {
							await nested(
								"conversation",
								async () =>
									await f.sql`SELECT scope_id FROM approval_operations WHERE ref=${b.ref}`,
							);
						};
						f.state.named = async () => {
							const [row] =
								await f.sql`SELECT ${sam.principalId}::text AS actor`;
							return [row.actor];
						};
					}
					const jobs =
						scenario === "direct"
							? [api.decide(sam, press(a))]
							: scenario === "sibling"
								? [
										api.read(sam, b.ref),
										reading.promise.then(() => api.list(sam)),
									]
								: [api.read(sam, a.ref), api.read(sam, b.ref)];
					const replies = await Promise.allSettled(jobs);
					const occupancy = await snapshot;
					ok(occupancy);
					console.log("nested DB", scenario, max, occupancy);
					const results = replies.map((r) => {
						if (r.status === "rejected") {
							equal(r.reason.errno, "25P03", String(r.reason));
							return "25P03";
						}
						if (Array.isArray(r.value)) {
							same(
								r.value.map((x) => x.ref),
								r.value.length ? [b.ref] : [],
							);
							return r.value.length ? "listed" : "omitted";
						}
						return required(r.value).phase;
					});
					if (max === 2 && !strict) {
						equal(
							occupancy.kind,
							scenario === "sibling" ? "conversation" : "held_actions",
						);
						ok(occupancy.outstanding);
						equal(occupancy.rows.length, 2);
						const active = occupancy.rows.filter((r) => r.stamp);
						same(
							new Map(active.map((r) => [r.pid, r.stamp])),
							occupancy.admitted,
						);
						equal(occupancy.admitted.size, scenario === "readers" ? 2 : 1);
						if (scenario === "readers") {
							equal(loads, 1);
							equal(inspections, 2);
						} else equal(occupancy.rows.find((r) => !r.stamp)?.state, "idle");
					}
					const [row] =
						await observer`SELECT phase,decision FROM approval_operations WHERE ref=${a.ref}`;
					equal(
						row.decision?.choice,
						row.phase === "queued" ? "approve" : undefined,
					);
					equal(f.effects.length, 0);
					release.resolve();
					await occupied;
					await f.drain();
					const actual = {
						results,
						phase: row.phase,
						effects: f.effects.length,
					};
					const want =
						scenario === "direct"
							? ["queued"]
							: scenario === "sibling"
								? ["open", "listed"]
								: ["open", "open"];
					const red =
						scenario === "direct"
							? ["25P03"]
							: scenario === "sibling"
								? ["25P03", "omitted"]
								: ["25P03", "25P03"];
					verify(
						scenario,
						max === capacity,
						actual,
						{
							results: red,
							phase: scenario === "sibling" ? "queued" : "open",
							effects: Number(scenario === "sibling"),
						},
						{
							results: want,
							phase: scenario === "readers" ? "open" : "queued",
							effects: Number(scenario !== "readers"),
						},
					);
				} finally {
					release.resolve();
					await occupied;
					await f.drain();
					peer?.runtime.dispose();
					await observer.close();
				}
			});
		});
	}
}

describe("Two connections alone do not prove a stall", () => {
	const fixture = managedFixture(2);
	test("a delayed rule with runnable work can resume on the same pool", async () => {
		const f = await fixture();
		const [card] = await f.issue();
		const entered = barrier(),
			resume = barrier();
		f.state.named = async () => {
			entered.resolve();
			await resume.promise;
			return [sam.principalId];
		};
		const answer = f.service().decide(sam, press(card));
		try {
			await entered.promise;
			equal(f.effects.length, 0);
		} finally {
			resume.resolve();
		}
		equal((await answer).phase, "queued");
		await f.drain();
		equal(f.effects.length, 1);
	});
	test("the very same PG backend can reacquire its own live advisory lock", async () => {
		const f = await fixture();
		const owner = await f.sql.reserve();
		const key = crypto.randomUUID();
		try {
			await owner`SELECT pg_advisory_lock(hashtextextended(${key},359))`;
			const tryRead = (sql) =>
				sql.begin(async (tx) => {
					const [row] =
						await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${key},359)) AS orphan`;
					return row.orphan;
				});
			equal(await tryRead(f.sql), false);
			equal(await tryRead(owner), true);
		} finally {
			await owner`SELECT pg_advisory_unlock(hashtextextended(${key},359))`;
			owner.release();
		}
	});
});

// A connection loss is not a process restart. Disconnect only the backend
// holding the fixture's exact advisory lock in this private scratch database.
for (const phase of ["queued", "dispatched"]) {
	describe(`Lost ${phase} lease`, () => {
		const fixture = managedFixture();
		test("a peer retires the receipt without creating a second invocation", async () => {
			const f = await fixture();
			const [card] = await f.issue();
			const api = f.service(),
				peer = f.peer();
			const request = press(card);
			const release = barrier(),
				started = barrier();
			const waiting =
				phase === "queued"
					? f.queue.run(f.key, () => release.promise)
					: undefined;
			f.state.effect = async () => {
				started.resolve();
				await release.promise;
			};
			try {
				const approved = required(await api.decide(sam, request));
				if (!waiting) await started.promise;
				equal((await peer.service.read(sam, card.ref)).phase, phase);
				const locks =
					await f.sql`SELECT pid,current_database() AS name FROM pg_locks
					WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database())
					AND pid<>pg_backend_pid() AND locktype='advisory' AND granted AND objsubid=1
					AND classid=((hashtextextended(${card.ref},359) >> 32) & 4294967295)::oid
					AND objid=(hashtextextended(${card.ref},359) & 4294967295)::oid`;
				equal(locks.length, 1);
				ok(/^roundtable_scratch_[0-9a-f]{32}$/.test(locks[0].name));
				const [lost] =
					await f.sql`SELECT pg_terminate_backend(${locks[0].pid},3000) AS disconnected`;
				equal(lost.disconnected, true);
				const expected = waiting ? "stale" : "unknown";
				const view = required(await peer.service.read(sam, card.ref));
				equal(view.phase, expected);
				same(view.decision, approved.decision);
				equal(view.target, undefined);
				equal((await peer.service.decide(sam, request)).phase, expected);
				equal(await peer.service.reissue(sam, card), undefined);
				if (!waiting) equal(f.effects[0].turn.signal.aborted, false);
			} finally {
				release.resolve();
				await waiting;
				await f.drain();
				peer.runtime.dispose();
			}
			f.restart();
			equal(
				(await f.service().decide(sam, request)).phase,
				waiting ? "stale" : "unknown",
			);
			await f.drain();
			equal(f.effects.length, waiting ? 0 : 1);
		});
	});
}

describe("Stop against a live owner", () => {
	const fixture = managedFixture();
	test("a delayed exact Stop returns the old receipt while its successor runs", async () => {
		const f = await fixture();
		const api = f.service();
		const [first] = await f.issue();
		const waiting = barrier(),
			resume = barrier(),
			started = barrier(),
			release = barrier();
		const early = stop(first);
		f.state.check = async (event) => {
			if (event.requestId === early.requestId) {
				waiting.resolve();
				await resume.promise;
			}
		};
		f.state.effect = async () => {
			started.resolve();
			await release.promise;
		};
		const pending = api.stop(sam, early);
		try {
			await waiting.promise;
			const winner = required(await api.stop(sam, stop(first)));
			equal(winner.phase, "cancelled");
			const fresh = required(await api.reissue(sam, first));
			equal(fresh.expiresAt, first.expiresAt);
			for (const key of ["ref", "generation", "target"])
				ok(fresh[key] !== first[key]);
			equal((await api.decide(sam, press(fresh))).phase, "queued");
			await started.promise;
			resume.resolve();
			same(await pending, winner);
			equal((await api.decide(sam, press(first))).phase, "cancelled");
			equal(
				await api.stop(sam, { ...stop(fresh), target: first.target }),
				undefined,
			);
			equal(f.effects[0].turn.signal.aborted, false);
			equal((await api.control(sam, fresh)).target, fresh.target);
		} finally {
			resume.resolve();
			release.resolve();
			await pending;
			await f.drain();
		}
		equal(f.effects.length, 1);
	});
	for (const stage of ["queued", "fence", "running"]) {
		for (const local of [false, true]) {
			test(`${stage}: ${local ? "owner" : "peer"} can only promise a signal it can send`, async () => {
				const f = await fixture(true, true);
				const api = f.service();
				const card = required((await f.issue())[0]);
				const peer = f.peer();
				const client = local ? api : peer.service;
				const request = press(card);
				const ready = barrier(),
					release = barrier();
				const counts = [f.state.models, f.state.judgments];
				let queueSignal,
					fenced = false,
					deliveries = 0;
				const wait = async () => {
					ready.resolve();
					await release.promise;
				};
				f.state.enqueue = async (call, id, signal, run) => {
					equal(id, request.requestId);
					queueSignal = signal;
					await f.queue.run(call.session, async () => {
						if (stage === "queued") await wait();
						await run();
					});
				};
				f.state.check = async (event) => {
					if (event.kind === "effect") fenced = true;
				};
				f.state.named = async () => {
					// Pause the effect's final lookup, not independent live checks by
					// readers while this exact invocation is still suspended.
					if (stage === "fence" && fenced) {
						fenced = false;
						await wait();
					}
					return [sam.principalId];
				};
				f.state.effect = async () => {
					deliveries++;
					if (stage === "running") await wait();
				};
				try {
					const approved = required(await api.decide(sam, request));
					equal(approved.phase, "queued");
					await ready.promise;
					const phase = stage === "queued" ? "queued" : "dispatched";
					equal(deliveries, Number(stage === "running"));
					const read = required(await client.read(sam, card.ref));
					equal(read.phase, phase);
					const targets = [
						read,
						await client.control(sam, card),
						await client.decide(sam, request),
					].map((v) => {
						if (!v?.target) return false;
						equal(v.target, card.target);
						return true;
					});
					const command = stop(card);
					const reply = await client.stop(sam, command);
					if (reply) same(reply.decision, approved.decision);
					equal((await client.stop(sam, command))?.stoppedAt, reply?.stoppedAt);
					const aborted = queueSignal.aborted;
					if (stage === "running")
						equal(f.effects[0].turn.signal.aborted, aborted);
					const ownerControl = await api.control(sam, card);
					release.resolve();
					await f.drain();
					const end = required(await api.read(sam, card.ref));
					same(end.decision, approved.decision);
					equal(end.target, undefined);
					equal(end.stoppedAt, reply?.stoppedAt);
					equal(f.effects.length, deliveries);
					same([f.state.models, f.state.judgments], counts);
					const observed = {
						targets,
						stop: reply?.phase ?? null,
						aborted,
						owner: ownerControl?.target === card.target,
						deliveries,
						final: end.phase,
					};
					const baseline = {
						targets: [true, true, true],
						stop: stage === "queued" ? "stopped" : "stopping",
						aborted: false,
						owner: false,
						deliveries: Number(stage !== "queued"),
						final: stage === "queued" ? "stopped" : "succeeded",
					};
					const wanted = local
						? {
								...baseline,
								aborted: true,
								deliveries: Number(stage === "running"),
								final: "stopped",
							}
						: {
								targets: [false, false, false],
								stop: null,
								aborted: false,
								owner: true,
								deliveries: 1,
								final: "succeeded",
							};
					verify(stage, local, observed, baseline, wanted);
				} finally {
					release.resolve();
					await f.drain();
					peer.runtime.dispose();
				}
			});
		}
	}
});
