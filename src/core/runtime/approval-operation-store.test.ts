import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL, type TransactionSQL } from "bun";
import { describeDb } from "../testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "../testing/fixture-database.ts";
import {
	type ApprovalEvent,
	type Phase,
	transitions,
} from "./approval-flow.ts";
import { approvalOperationsMigration } from "./approval-migration.ts";
import {
	ApprovalOperationStore,
	type DispatchTicket,
} from "./approval-operation-store.ts";
import {
	type Binding,
	type Decision,
	InvalidOperation,
	type Operation,
	type OperationSource,
} from "./approval-record.ts";

interface Payload {
	tool: "send";
	canonical: string;
}
const source: OperationSource<Payload> = {
	name: "tools",
	version: 1,
	accepts(value): value is Payload {
		return (
			!!value &&
			typeof value === "object" &&
			Object.keys(value).length === 2 &&
			"tool" in value &&
			value.tool === "send" &&
			"canonical" in value &&
			value.canonical === "{}"
		);
	},
};
const store = new ApprovalOperationStore(source);
const allow = async () => true;
const deny = async () => false;
function held(ttl = 60_000): Binding<Payload> {
	const heldAt = Date.now();
	return {
		heldAt,
		expiresAt: heldAt + ttl,
		origin: {
			channel: "room:a",
			turn: "turn",
			presenter: "knight",
			requester: "pat",
			speaker: "sam",
		},
		scope: { id: crypto.randomUUID(), generation: "seat-1" },
		target: { id: "destination", generation: "version-1" },
		audience: { policy: "rule-1", speakerOnly: true, approverIds: [] },
		payload: { tool: "send", canonical: "{}" },
	};
}
function request(principalId = "ada") {
	return {
		requestId: crypto.randomUUID(),
		actor: { principalId, identity: `native:${principalId}` },
	};
}
function press(
	choice: Decision["choice"] = "approve",
	principal = "ada",
): Decision {
	return { ...request(principal), choice };
}
function required<T>(value: T | undefined): T {
	if (!value) throw new Error("expected an operation result");
	return value;
}
async function advance(
	a: Operation<Payload>,
	event: ApprovalEvent,
	ticket?: DispatchTicket,
) {
	switch (event) {
		case "approve":
		case "decline":
			return run((tx) => store.decide(tx, a.key, press(event), allow));
		case "withdraw":
		case "invalidate":
			return run((tx) => store.close(tx, a.key, event));
		case "expire":
			return db.sql`SELECT pg_sleep(0.26)`;
		case "stop":
			return run((tx) => store.stop(tx, a.key, request(), allow));
		case "dispatch":
			return store.claim(required(ticket), run, allow);
		default:
			return run((tx) =>
				store.finish(tx, a.key, required(ticket).invocationId, event),
			);
	}
}

let db: ScratchDatabase;
let other: SQL;
const run = <T>(work: (tx: TransactionSQL) => Promise<T>) => db.sql.begin(work);
const publish = async (binding = held()) =>
	required(await run((tx) => store.publish(tx, binding, allow)));
const read = async ({ key }: Operation<Payload>) =>
	required(await run((tx) => store.read(tx, key)));
const approve = async ({ key }: Operation<Payload>) =>
	required((await run((tx) => store.decide(tx, key, press(), allow)))?.ticket);

describeDb("one durable approval per occurrence", () => {
	beforeAll(async () => {
		db = await scratchDatabase();
		await approvalOperationsMigration.up(db.sql);
		other = new SQL(db.url, { max: 2 });
	});
	afterAll(async () => {
		await other.close();
		await db.drop();
	});

	test("identical siblings stay independent; reload requires a matching source, scope and payload", async () => {
		const binding = held();
		const a = await publish(binding);
		const b = await publish(binding);
		for (const k of ["ref", "generation", "controlId"] as const)
			expect(a.key[k]).not.toBe(b.key[k]);
		binding.target.generation = "replaced";
		binding.audience.approverIds = null;
		const restart = new ApprovalOperationStore(source);
		expect(await other.begin((tx) => restart.read(tx, a.key))).toEqual(a);
		expect(
			await other.begin((tx) => restart.pending(tx, binding.scope)),
		).toHaveLength(2);
		expect(
			await run((tx) =>
				store.pending(tx, { ...binding.scope, generation: "replaced" }),
			),
		).toEqual([]);
		for (const changed of [
			{ ...source, version: 2 },
			{ ...source, name: "other" },
		]) {
			expect(
				await run((tx) => new ApprovalOperationStore(changed).read(tx, a.key)),
			).toBeUndefined();
		}
		const decline = press("decline");
		const result = await run((tx) => store.decide(tx, a.key, decline, allow));
		expect(result).toMatchObject({
			changed: true,
			current: { phase: "declined", decision: decline },
		});
		expect(result?.ticket).toBeUndefined();
		expect(await run((tx) => store.decide(tx, a.key, decline, allow))).toEqual({
			changed: false,
			current: required(result).current,
		});
		expect(await run((tx) => store.pending(tx, binding.scope))).toEqual([b]);
	});

	test("owner rollback hides publication and decisions; the deciding transaction cannot dispatch", async () => {
		const binding = held();
		await expect(
			run(async (tx) => {
				required(await store.publish(tx, binding, allow));
				expect(
					await other.begin((t) => store.pending(t, binding.scope)),
				).toEqual([]);
				throw new Error("lost lease");
			}),
		).rejects.toThrow("lost lease");
		expect(await run((tx) => store.pending(tx, binding.scope))).toEqual([]);
		const a = await publish(binding);
		const input = press();
		let lost: DispatchTicket | undefined;
		await expect(
			run(async (tx) => {
				lost = required((await store.decide(tx, a.key, input, allow))?.ticket);
				throw new Error("owner rollback");
			}),
		).rejects.toThrow("owner rollback");
		expect(await read(a)).toEqual(a);
		await run(async (tx) => {
			const ticket = required(
				(await store.decide(tx, a.key, input, allow))?.ticket,
			);
			expect(await store.claim(ticket, (work) => work(tx), allow)).toBe(false);
		});
		expect(await store.claim(required(lost), run, allow)).toBe(false);
		expect((await read(a)).phase).toBe("queued");
	});

	test("competing clients see the same winner, one ticket and no replay on lost acknowledgement", async () => {
		const a = await publish();
		const inputs = [press(), press("approve", "bo")] as const;
		const results = await Promise.all([
			run((tx) => store.decide(tx, a.key, inputs[0], allow)),
			other.begin((tx) => store.decide(tx, a.key, inputs[1], allow)),
		]);
		expect(results.filter((r) => r?.changed)).toHaveLength(1);
		expect(results[0]?.current).toEqual(results[1]?.current);
		const winner = results.findIndex((r) => r?.changed);
		const ticket = required(results[winner]?.ticket);
		const restart = new ApprovalOperationStore(source);
		const replay = await other.begin((tx) =>
			restart.decide(tx, a.key, required(inputs[winner]), allow),
		);
		expect(replay).toEqual({
			changed: false,
			current: required(results[0]).current,
		});
		expect(replay?.current.decision?.at).toBeGreaterThanOrEqual(
			a.binding.heldAt,
		);
		expect(await restart.claim(ticket, run, allow)).toBe(false);
		expect(await store.claim({ ...ticket }, run, allow)).toBe(false);
		const claims = await Promise.all([
			store.claim(ticket, run, allow),
			store.claim(ticket, run, allow),
		]);
		expect(claims.filter(Boolean)).toHaveLength(1);
		expect(
			await run((tx) =>
				store.finish(tx, a.key, crypto.randomUUID(), "succeeded"),
			),
		).toBe(false);
		expect(
			await run((tx) =>
				restart.finish(tx, a.key, ticket.invocationId, "unknown"),
			),
		).toBe(true);
		expect(
			await run((tx) =>
				restart.finish(tx, a.key, ticket.invocationId, "succeeded"),
			),
		).toBe(false);
		const done = await read(a);
		expect(done.phase).toBe("unknown");
		expect(done.decision).toEqual(replay?.current.decision ?? null);
		expect(await run((tx) => store.reissue(tx, a.key, allow))).toBeUndefined();
		expect(await run((tx) => store.decide(tx, a.key, press(), allow))).toEqual({
			changed: false,
			current: done,
		});
	});

	test("a failed or uncertain dispatch commit never returns permission or permits a retry", async () => {
		for (const committed of [false, true]) {
			const a = await publish();
			const ticket = await approve(a);
			await expect(
				store.claim(
					ticket,
					async (work) => {
						await run(async (tx) => {
							await work(tx);
							if (!committed) throw new Error("rollback");
						});
						throw new Error("lost commit response");
					},
					allow,
				),
			).rejects.toThrow(committed ? "lost commit response" : "rollback");
			expect((await read(a)).phase).toBe(committed ? "dispatched" : "queued");
			expect(await store.claim(ticket, run, allow)).toBe(false);
			expect(
				(await run((tx) => store.decide(tx, a.key, press(), allow)))?.ticket,
			).toBeUndefined();
		}
	});

	test("a rejected actor cannot read a receipt or revoke the card; target drift fences dispatch", async () => {
		expect(await run((tx) => store.publish(tx, held(), deny))).toBeUndefined();
		const a = await publish();
		expect(
			await run((tx) => store.decide(tx, a.key, press(), deny)),
		).toBeUndefined();
		expect(
			await run((tx) => store.stop(tx, a.key, request(), deny)),
		).toBeUndefined();
		expect(await read(a)).toEqual(a);
		const ticket = await approve(a);
		expect(
			await run((tx) => store.decide(tx, a.key, press(), deny)),
		).toBeUndefined();
		expect(
			await store.claim(ticket, run, async (tx, current) => {
				expect(current.binding).toEqual(a.binding);
				expect(await tx`SELECT 1`).toHaveLength(1);
				return current.binding.target.generation === "replacement";
			}),
		).toBe(false);
		const stale = await run((tx) => store.close(tx, a.key, "invalidate"));
		expect(stale?.current.phase).toBe("stale");
		expect(stale?.current.decision?.choice).toBe("approve");
	});

	test("Stop wins before answer or at dequeue; fresh issuance never retargets either stale press", async () => {
		for (const queued of [false, true]) {
			const a = await publish();
			const old = press();
			const approved = queued
				? await run((tx) => store.decide(tx, a.key, old, allow))
				: undefined;
			const stop = request();
			const first = required(
				await run((tx) => store.stop(tx, a.key, stop, allow)),
			);
			expect(first.current.phase).toBe(queued ? "stopped" : "cancelled");
			expect(first.current.decision).toEqual(
				approved?.current.decision ?? null,
			);
			if (queued)
				expect(await store.claim(required(approved?.ticket), run, allow)).toBe(
					false,
				);
			const b = required(await run((tx) => store.reissue(tx, a.key, allow)));
			expect(b.binding).toEqual(a.binding);
			expect(b.decision).toBeNull();
			expect(
				await run((tx) => store.reissue(tx, a.key, allow)),
			).toBeUndefined();
			for (const k of ["ref", "generation", "controlId"] as const) {
				expect(a.key[k]).not.toBe(b.key[k]);
				const mixed = { ...b.key, [k]: a.key[k] };
				expect(
					await run((tx) => store.stop(tx, mixed, request(), allow)),
				).toBeUndefined();
				expect(
					await run((tx) => store.decide(tx, mixed, old, allow)),
				).toBeUndefined();
			}
			expect(await run((tx) => store.stop(tx, a.key, stop, allow))).toEqual({
				changed: false,
				current: first.current,
			});
			expect(
				(await run((tx) => store.decide(tx, a.key, old, allow)))?.changed,
			).toBe(false);
			if (queued)
				await expect(
					run((tx) => store.decide(tx, b.key, old, allow)),
				).rejects.toThrow();
			expect(await read(b)).toEqual(b);
			expect(await store.claim(await approve(b), run, allow)).toBe(true);
		}
	});

	test("a racing dequeue sees Stop only if the owner's transaction committed", async () => {
		for (const commit of [true, false]) {
			const a = await publish();
			const ticket = await approve(a);
			const started = Promise.withResolvers<void>();
			let claim: Promise<boolean> | undefined;
			const stopping = run(async (tx) => {
				const change = await store.stop(tx, a.key, request(), allow);
				expect(change?.changed).toBe(true);
				claim = store.claim(
					ticket,
					(work) =>
						other.begin(async (waiter) => {
							started.resolve();
							return work(waiter);
						}),
					allow,
				);
				await started.promise;
				if (!commit) throw new Error("stop rollback");
			});
			if (commit) await stopping;
			else await expect(stopping).rejects.toThrow("stop rollback");
			expect(await claim).toBe(!commit);
			expect((await read(a)).phase).toBe(commit ? "stopped" : "dispatched");
		}
	});

	test("a decision arriving while the owner stops the open occurrence cannot compete after commit", async () => {
		const a = await publish();
		const pending = Promise.withResolvers<void>();
		let answer: ReturnType<typeof store.decide> | undefined;
		await run(async (tx) => {
			await store.stop(tx, a.key, request(), allow);
			answer = other.begin(async (waiter) => {
				pending.resolve();
				return store.decide(waiter, a.key, press(), allow);
			});
			await pending.promise;
		});
		expect(await answer).toMatchObject({
			changed: false,
			current: { phase: "cancelled", decision: null },
		});
	});

	test("a pending answer waits past the deadline under another client's row lock", async () => {
		const a = await publish(held(600));
		const waiting = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const lock = run(async (tx) => {
			await store.read(tx, a.key);
			waiting.resolve();
			await release.promise;
			await tx`SELECT pg_sleep(greatest(0,extract(epoch FROM (${new Date(a.binding.expiresAt)}::timestamptz - clock_timestamp()))))`;
		});
		await waiting.promise;
		const result = await other.begin(async (tx) => {
			const [time] =
				await tx`SELECT now() < ${new Date(a.binding.expiresAt)} AS before`;
			release.resolve();
			expect(time.before).toBe(true);
			return store.decide(tx, a.key, press(), allow);
		});
		await lock;
		expect(result?.current).toMatchObject({ phase: "expired", decision: null });
		expect(result?.ticket).toBeUndefined();
		expect(await run((tx) => store.pending(tx, a.binding.scope))).toEqual([]);
	});

	test("expiry during a recheck fences both the approval and the execution update", async () => {
		for (const queued of [false, true]) {
			const a = await publish(held(250));
			const delayed = async (tx: TransactionSQL) => {
				await tx`SELECT pg_sleep(0.26)`;
				return true;
			};
			if (queued)
				expect(await store.claim(await approve(a), run, delayed)).toBe(false);
			else
				expect(
					(await run((tx) => store.decide(tx, a.key, press(), delayed)))
						?.changed,
				).toBe(false);
			const current = await read(a);
			expect(current.phase).toBe("expired");
			expect(current.dispatched).toBe(false);
			expect(!!current.decision).toBe(queued);
		}
	});

	test("unbound, lossy and unrecognized rows cannot become executable", async () => {
		const binding = held();
		const malformed = [
			{ audience: undefined },
			{ scope: { ...binding.scope, generation: " " } },
			{ origin: null },
			{ target: {} },
			{ payload: {} },
			{ payload: { ...binding.payload, callback: allow } },
			{ payload: { canonical: "{}", tool: "changed" } },
			{ expiresAt: binding.heldAt + 86_400_001 },
			{ expiresAt: Number.NaN },
		];
		for (const fields of malformed) {
			await expect(
				run((tx) =>
					store.publish(
						tx,
						{ ...binding, ...fields } as Binding<Payload>,
						allow,
					),
				),
			).rejects.toThrow(InvalidOperation);
		}
		const a = await publish();
		await db.sql`UPDATE approval_operations SET binding='{}' WHERE ref=${a.key.ref}`;
		await expect(read(a)).rejects.toThrow(InvalidOperation);
		await expect(approve(a)).rejects.toThrow(InvalidOperation);
		const b = await publish();
		const ticket = await approve(b);
		await db.sql`UPDATE approval_operations SET binding='not json' WHERE ref=${b.key.ref}`;
		await expect(store.claim(ticket, run, allow)).rejects.toThrow(
			InvalidOperation,
		);
	});

	for (const [from, edges] of Object.entries(transitions)) {
		for (const [event, to] of Object.entries(edges)) {
			test(`${from} + ${event} becomes ${to}`, async () => {
				const a = await publish(held(event === "expire" ? 250 : 60_000));
				const ticket = from === "open" ? undefined : await approve(a);
				if (from === "dispatched" || from === "stopping")
					expect(await store.claim(required(ticket), run, allow)).toBe(true);
				if (from === "stopping")
					await run((tx) => store.stop(tx, a.key, request(), allow));
				expect((await read(a)).phase).toBe(from as Phase);
				await advance(a, event as ApprovalEvent, ticket);
				expect((await read(a)).phase).toBe(to as Phase);
			});
		}
	}

	test("a delayed Stop names the original invocation, not its running sibling or its result", async () => {
		const a = await publish();
		const b = await publish(a.binding);
		const ticket = await approve(a);
		expect(await store.claim(ticket, run, allow)).toBe(true);
		expect(await store.claim(await approve(b), run, allow)).toBe(true);
		const stop = request();
		const stopped = await run((tx) => store.stop(tx, a.key, stop, allow));
		expect(stopped?.current).toMatchObject({
			phase: "stopping",
			dispatched: true,
			decision: { invocationId: ticket.invocationId },
			stop,
		});
		expect((await read(b)).phase).toBe("dispatched");
		expect(
			await run((tx) =>
				store.finish(tx, a.key, ticket.invocationId, "succeeded"),
			),
		).toBe(true);
		expect(
			(await run((tx) => store.stop(tx, a.key, stop, allow)))?.current,
		).toMatchObject({ phase: "succeeded", stop });
	});
});
