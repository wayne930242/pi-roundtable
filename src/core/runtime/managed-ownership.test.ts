import { expect, spyOn, test } from "bun:test";
import type { SQL, TransactionSQL } from "bun";
import { describeDb } from "../testing/database.ts";
import {
	ada,
	managedFixture,
	press,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";
import { ApprovalOperationStore } from "./approval-operation-store.ts";

const barrier = () => Promise.withResolvers<void>();

// Hold or lose only the response of a real, successful COMMIT. Select the
// transaction from the source callback, not by counting unrelated commits.
function commitReplies(sql: SQL) {
	const replies = new WeakMap<TransactionSQL, () => Promise<void>>();
	const begin = sql.begin;
	const reserve = sql.reserve;
	function intercept(client: SQL) {
		client.begin = new Proxy(client.begin, {
			async apply(start, context, [work]) {
				let reply: (() => Promise<void>) | undefined;
				const result = await Reflect.apply(start, context, [
					async (tx: TransactionSQL) => {
						const value = await work(tx);
						reply = replies.get(tx);
						return value;
					},
				]);
				await reply?.();
				return result;
			},
		});
	}
	intercept(sql);
	sql.reserve = async (...args) => {
		const client = await reserve.call(sql, ...args);
		intercept(client);
		return client;
	};
	return {
		replies,
		[Symbol.dispose]() {
			sql.begin = begin;
			sql.reserve = reserve;
		},
	};
}

describeDb("two-slot transaction ownership", () => {
	const fixture = managedFixture(2);
	test("loss of the shared backend retires every pin without poisoning the next admission", async () => {
		const f = await fixture();
		const owner = f.service(),
			peer = f.peer().service;
		const [a, b, unobserved, fresh] = await f.issue(4);
		const release = barrier();
		const occupied = f.queue.run(f.key, () => release.promise);
		try {
			expect((await owner.decide(sam, press(required(a))))?.phase).toBe(
				"queued",
			);
			expect((await peer.decide(sam, press(required(b))))?.phase).toBe(
				"queued",
			);
			expect((await peer.decide(sam, press(required(unobserved))))?.phase).toBe(
				"queued",
			);
			const locks =
				await f.sql`SELECT pid, current_database() AS name FROM pg_locks
				WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database())
				AND pid<>pg_backend_pid() AND locktype='advisory' AND granted AND objsubid=1`;
			expect(locks).toHaveLength(3);
			expect(locks[0].pid).toBe(locks[1].pid);
			expect(locks[0].pid).toBe(locks[2].pid);
			expect(locks[0].name).toMatch(/^roundtable_scratch_[0-9a-f]{32}$/);
			const [lost] =
				await f.sql`SELECT pg_terminate_backend(${locks[0].pid},3000) AS disconnected`;
			expect(lost.disconnected).toBe(true);
			for (const card of [required(a), required(b)]) {
				expect((await peer.read(sam, card.ref))?.phase).toBe("stale");
				expect(await owner.control(sam, card)).toBeUndefined();
			}
			expect((await owner.decide(sam, press(required(fresh))))?.phase).toBe(
				"queued",
			);
		} finally {
			release.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(1);
		expect((await peer.read(sam, required(unobserved).ref))?.phase).toBe(
			"stale",
		);
		expect((await owner.read(sam, required(fresh).ref))?.phase).toBe(
			"succeeded",
		);
	});
	test("a late approval cannot reserve the slot needed by a cold read", async () => {
		const f = await fixture();
		const [a, b] = await f.issue(2);
		f.restart();
		const peer = f.peer().service;
		const reading = barrier(),
			resume = barrier(),
			release = barrier();
		const occupied = f.queue.run(f.key, () => release.promise);
		const admissions: { pid: number; xid: string }[] = [];
		f.state.check = async (e, tx) => {
			if (e.kind !== "read" && e.kind !== "decide") return;
			await tx.unsafe("SET LOCAL idle_in_transaction_session_timeout='1400ms'");
			const [held] =
				await tx`SELECT pg_backend_pid() AS pid, pg_current_xact_id()::text AS xid`;
			admissions.push(held);
			if (admissions.length === 1) {
				reading.resolve();
				await resume.promise;
			}
			// Verify a distinct ordinary connection sees this exact transaction
			// still alive. A timeout that frees a backend cannot pass this test.
			const [found] =
				await f.sql`SELECT pg_backend_pid() AS pid FROM pg_locks WHERE pid=${held.pid}
				AND locktype='transactionid' AND transactionid::text=${held.xid} AND granted`;
			expect(required(found).pid).not.toBe(held.pid);
		};
		f.state.named = async () => {
			const [row] = await f.sql`SELECT ${sam.principalId}::text AS id`;
			return [row.id];
		};
		const first = f.service().read(sam, required(a).ref);
		try {
			await reading.promise;
			const locate = spyOn(ApprovalOperationStore.prototype, "locate");
			const second = peer.decide(sam, press(required(b)));
			try {
				expect(locate).toHaveBeenCalledTimes(1);
				await locate.mock.results[0]?.value;
			} finally {
				locate.mockRestore();
				resume.resolve();
			}
			const settled = await Promise.allSettled([first, second]);
			for (const item of settled)
				if (item.status === "rejected") throw item.reason;
			expect((await first)?.phase).toBe("open");
			expect((await second)?.phase).toBe("queued");
			expect(admissions).toHaveLength(2);
			expect(admissions[0]?.pid).toBe(admissions[1]?.pid);
			expect(admissions[0]?.xid).not.toBe(admissions[1]?.xid);
			const [pin] =
				await f.sql`SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted
				AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
				AND classid=((hashtextextended(${required(b).ref},359)>>32)&4294967295)::oid
				AND objid=(hashtextextended(${required(b).ref},359)&4294967295)::oid AND objsubid=1`;
			expect(pin.pid).toBe(admissions[1]?.pid);
			expect((await f.service().read(sam, required(b).ref))?.phase).toBe(
				"queued",
			);
			expect(await f.runtime().hasHeldActions(f.key)).toBe(true);
			expect(f.effects).toHaveLength(0);
		} finally {
			resume.resolve();
			release.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(1);
	});
});

describeDb("exact Stop and commit responses", () => {
	const fixture = managedFixture();
	test("only an authorized Stop on the exact live peer target can report unavailability", async () => {
		const f = await fixture();
		const [card, open] = await f.issue(2);
		const api = f.service(),
			peer = f.peer().service;
		const pending = barrier();
		const occupied = f.queue.run(f.key, () => pending.promise);
		let notices = 0;
		const unavailable = () => {
			notices++;
		};
		try {
			const command = stop(required(card));
			await api.decide(sam, press(required(card)));
			f.state.canDecide = false;
			expect(await peer.stop({}, command, unavailable)).toBeUndefined();
			f.state.canStop = false;
			expect(await peer.stop(ada, command, unavailable)).toBeUndefined();
			f.state.canStop = true;
			expect(
				await peer.stop(
					ada,
					{ ...command, target: crypto.randomUUID() },
					unavailable,
				),
			).toBeUndefined();
			expect(notices).toBe(0);
			expect(await peer.stop(ada, command, unavailable)).toBeUndefined();
			expect(notices).toBe(1);
			expect((await api.stop(ada, command, unavailable))?.phase).toBe(
				"stopped",
			);
			expect(
				(await peer.stop(ada, stop(required(open)), unavailable))?.phase,
			).toBe("cancelled");
			expect(notices).toBe(1);
		} finally {
			pending.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
	});
	test("a rejected approval or Stop commit neither spends a grant nor aborts an invocation", async () => {
		const f = await fixture(true, true);
		const card = required((await f.issue())[0]);
		const api = f.service();
		const release = barrier();
		const occupied = f.queue.run(f.key, () => release.promise);
		let signal: AbortSignal | undefined;
		f.state.enqueue = async (call, _id, current, run) => {
			signal = current;
			await f.queue.run(call.session, run);
		};
		let fail = "decide";
		f.state.check = async (event, tx) => {
			if (event.kind !== fail) return;
			await tx`CREATE TEMP TABLE required_proof (id int primary key) ON COMMIT DROP`;
			await tx`CREATE TEMP TABLE missing_proof (id int REFERENCES required_proof(id) DEFERRABLE INITIALLY DEFERRED) ON COMMIT DROP`;
			await tx`INSERT INTO missing_proof VALUES (1)`;
		};
		try {
			await expect(api.decide(sam, press(card))).rejects.toThrow();
			expect(signal).toBeUndefined();
			expect((await api.read(sam, card.ref))?.phase).toBe("open");
			fail = "stop";
			expect((await api.decide(sam, press(card)))?.phase).toBe("queued");
			await expect(api.stop(sam, stop(card))).rejects.toThrow();
			expect(required(signal).aborted).toBe(false);
			expect((await api.control(sam, card))?.target).toBe(card.target);
			expect(f.effects).toHaveLength(0);
		} finally {
			release.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(1);
	});
	test("a committed decision already has a signal before the queue can attach", async () => {
		const f = await fixture(true, true);
		const card = required((await f.issue())[0]);
		const api = f.service();
		const committed = barrier(),
			resume = barrier();
		using hook = commitReplies(f.sql);
		f.state.check = async (e, tx) => {
			if (e.kind === "decide")
				hook.replies.set(tx, async () => {
					committed.resolve();
					await resume.promise;
				});
		};
		let attached: boolean | undefined;
		f.state.enqueue = async (call, _id, signal, run) => {
			attached = signal.aborted;
			await f.queue.run(call.session, run);
		};
		const deciding = api.decide(sam, press(card));
		try {
			await committed.promise;
			expect(attached).toBeUndefined();
			expect((await api.control(sam, card))?.target).toBe(card.target);
			expect((await api.stop(sam, stop(card)))?.phase).toBe("stopped");
		} finally {
			resume.resolve();
			await deciding;
			await f.drain();
		}
		expect(attached).toBe(true);
		expect((await deciding)?.target).toBeUndefined();
		expect(f.effects).toHaveLength(0);
	});
	test("a queued Stop retry must signal before replying even after the row became stopped", async () => {
		const f = await fixture(true, true);
		const api = f.service(),
			peer = f.peer().service;
		const card = required((await f.issue())[0]);
		const command = stop(card);
		const committed = barrier(),
			resume = barrier(),
			release = barrier();
		const occupied = f.queue.run(f.key, () => release.promise);
		using hook = commitReplies(f.sql);
		let queued: AbortSignal | undefined;
		f.state.enqueue = async (call, _id, signal, run) => {
			queued = signal;
			await f.queue.run(call.session, run);
		};
		f.state.check = async (e, tx) => {
			if (e.requestId === command.requestId)
				hook.replies.set(tx, async () => {
					committed.resolve();
					await resume.promise;
				});
		};
		await api.decide(sam, press(card));
		const first = api.stop(sam, command);
		try {
			await committed.promise;
			expect(queued?.aborted).toBe(false);
			const foreign = await peer.stop(sam, stop(card));
			const local = await api.stop(sam, stop(card));
			expect(local?.phase).toBe("stopped");
			expect({ foreign, delivered: queued?.aborted }).toEqual({
				foreign: undefined,
				delivered: true,
			});
			resume.resolve();
			expect(await first).toEqual(local);
			const retired = barrier();
			const unwatch = api.watch(() => retired.resolve());
			release.resolve();
			await retired.promise;
			unwatch();
		} finally {
			resume.resolve();
			release.resolve();
			await first;
			await occupied;
			await f.drain();
		}
		expect(await peer.stop(sam, command)).toEqual(await first);
		expect(f.effects).toHaveLength(0);
	});
	test("overlapping Stop replies cannot outrun the exact signal at the last lookup", async () => {
		const f = await fixture(true, true);
		const api = f.service(),
			peer = f.peer().service;
		let queued: AbortSignal | undefined;
		f.state.enqueue = async (call, _id, signal, run) => {
			queued = signal;
			await f.queue.run(call.session, run);
		};
		const card = required((await f.issue())[0]);
		const command = stop(card);
		const committed = barrier(),
			resume = barrier(),
			lookup = barrier(),
			release = barrier();
		using hook = commitReplies(f.sql);
		let atFence = false;
		f.state.check = async (e, tx) => {
			if (e.kind === "effect") atFence = true;
			if (e.requestId === command.requestId)
				hook.replies.set(tx, async () => {
					committed.resolve();
					await resume.promise;
				});
		};
		f.state.named = async () => {
			if (atFence) {
				lookup.resolve();
				await release.promise;
			}
			return [sam.principalId];
		};
		await api.decide(sam, press(card));
		await lookup.promise;
		const first = api.stop(sam, command);
		try {
			await committed.promise;
			const foreign = await peer.stop(sam, stop(card));
			const local = await api.stop(sam, stop(card));
			expect(local?.phase).toBe("stopping");
			expect({ foreign, delivered: queued?.aborted }).toEqual({
				foreign: undefined,
				delivered: true,
			});
			release.resolve();
			resume.resolve();
			expect(await first).toEqual(local);
		} finally {
			resume.resolve();
			release.resolve();
			await first;
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
	});
	test("a lost decision response cannot enqueue or keep an orphan alive", async () => {
		const f = await fixture();
		const api = f.service();
		const card = required((await f.issue())[0]);
		const request = press(card);
		using hook = commitReplies(f.sql);
		f.state.check = async (event, tx) => {
			if (event.kind === "decide")
				hook.replies.set(tx, async () => {
					throw new Error("lost reply");
				});
		};
		await expect(api.decide(sam, request)).rejects.toThrow("lost reply");
		f.state.check = async () => {};
		await f.drain();
		expect(await api.control(ada, card)).toBeUndefined();
		expect(await api.decide(sam, request)).toMatchObject({
			phase: "stale",
			decision: { choice: "approve" },
		});
		expect(await api.reissue(sam, card)).toBeUndefined();
		expect(f.effects).toHaveLength(0);
	});
});
