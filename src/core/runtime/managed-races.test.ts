import { expect, test } from "bun:test";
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
import { managedSource } from "./managed-record.ts";
import { PendingConfirmationStore } from "./pending-confirmation-store.ts";

const barrier = () => Promise.withResolvers<void>();

describeDb("managed operation races", () => {
	const fixture = managedFixture();
	test("cold readers cannot replace the grant gate of an already restored session", async () => {
		const f = await fixture();
		const [a, b] = await f.issue(2);
		f.restart();
		const api = f.service();
		const loading = barrier(),
			resume = barrier(),
			other = barrier();
		let loads = 0;
		f.confirmations.load = async () => {
			loads++;
			loading.resolve();
			await resume.promise;
			return undefined;
		};
		f.state.check = async (e) => {
			if (e.key?.ref === b?.ref) other.resolve();
		};
		const first = api.read(sam, required(a).ref);
		await loading.promise;
		const second = api.read(sam, required(b).ref);
		await other.promise;
		// Let the second read pass its operation lock while the first load is in flight.
		await f.sql`SELECT pg_sleep(0.02)`;
		resume.resolve();
		await Promise.all([first, second]);
		await api.decide(sam, press(required(a)));
		await f.drain();
		expect(loads).toBe(1);
		expect(f.effects[0]?.turn.approvedBy?.principalId).toBe(sam.principalId);
	});
	test("losing the finish commit seals the dispatched attempt as unknown on restart", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		const request = press(card);
		await f.sql.unsafe(
			`CREATE FUNCTION fail_finish() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'lost result'; END; $$ LANGUAGE plpgsql`,
		);
		await f.sql.unsafe(
			`CREATE TRIGGER lose_finish BEFORE UPDATE ON approval_operations FOR EACH ROW WHEN (NEW.phase IN ('succeeded','failed','stopped','unknown')) EXECUTE FUNCTION fail_finish()`,
		);
		try {
			await f.service().decide(sam, request);
			await f.drain();
		} finally {
			await f.sql.unsafe("DROP TRIGGER lose_finish ON approval_operations");
		}
		f.restart();
		const api = f.service();
		expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
		const after = await api.read(sam, card.ref);
		expect(after?.phase).toBe("unknown");
		expect(after?.target).toBeUndefined();
		expect((await api.decide(sam, request))?.phase).toBe("unknown");
		expect((await api.stop(sam, stop(card)))?.phase).toBe("unknown");
		expect(await api.reissue(sam, card)).toBeUndefined();
		await f.drain();
		expect(f.effects).toHaveLength(1);
	});
	test("orphaned decisions and uncertain claims retain the receipt but no target or retry", async () => {
		const f = await fixture();
		const original = new ApprovalOperationStore(managedSource);
		const cards = await f.issue(2);
		for (const [i, card] of cards.entries()) {
			const op = required(await original.locate(f.sql, card.ref));
			const result = required(
				await f.sql.begin((tx) =>
					original.decide(
						tx,
						op.key,
						{
							choice: "approve",
							requestId: crypto.randomUUID(),
							actor: { identity: sam.id, principalId: sam.principalId },
						},
						async () => true,
					),
				),
			);
			if (i)
				await original.claim(
					required(result.ticket),
					(work) => f.sql.begin(work),
					async () => true,
				);
		}
		f.restart();
		for (const [i, card] of cards.entries()) {
			const after = await f.service().read(sam, card.ref);
			expect(after?.phase).toBe(i ? "unknown" : "stale");
			expect(after?.decision?.choice).toBe("approve");
			expect(after?.target).toBeUndefined();
			expect(await f.service().reissue(sam, card)).toBeUndefined();
		}
		expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
		expect(f.effects).toHaveLength(0);
	});
	test("early adapter return or throw cannot detach the running signal", async () => {
		for (const reject of [false, true]) {
			const f = await fixture(true, true);
			const api = f.service();
			const card = required((await f.issue())[0]);
			const started = barrier(),
				end = barrier(),
				returned = barrier();
			f.state.effect = async () => {
				started.resolve();
				await end.promise;
			};
			f.state.enqueue = async (call, _id, _signal, run) => {
				void f.queue.run(call.session, run);
				await started.promise;
				returned.resolve();
				if (reject) throw new Error("adapter disconnected");
			};
			try {
				await api.decide(sam, press(card));
				await returned.promise;
				await f.sql`SELECT pg_sleep(0.02)`;
				expect(await f.runtime().hasHeldActions(f.key)).toBe(true);
				expect((await api.stop(sam, stop(card)))?.phase).toBe("stopping");
				expect(f.effects[0]?.turn.signal?.aborted).toBe(true);
			} finally {
				end.resolve();
				await f.drain();
			}
		}
	});
	test("Stop rechecks the approved request UUID after waiting on the source lock", async () => {
		const f = await fixture();
		const api = f.service();
		const card = required((await f.issue())[0]);
		const locked = barrier(),
			resume = barrier(),
			busy = barrier(),
			start = barrier();
		const occupied = f.queue.run(f.key, () => busy.promise);
		let checked: string | undefined;
		f.state.check = async (e, tx) => {
			if (e.kind === "stop") start.resolve();
			await tx`SELECT pg_advisory_xact_lock(359)`;
			if (e.kind === "decide") {
				locked.resolve();
				await resume.promise;
			}
			if (e.kind === "stop") checked = e.decisionRequestId;
		};
		const request = press(card);
		const deciding = api.decide(sam, request);
		await locked.promise;
		const stopping = api.stop(sam, stop(card));
		try {
			await start.promise;
			resume.resolve();
			expect((await deciding)?.phase).toBe("queued");
			expect((await stopping)?.phase).toBe("stopped");
			expect(checked).toBe(request.requestId);
		} finally {
			resume.resolve();
			busy.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
	});
	for (const phase of ["queued", "dispatched"] as const)
		test(`a peer cannot advertise or acknowledge Stop for a ${phase} invocation`, async () => {
			const f = await fixture();
			const owner = f.service(),
				peer = f.peer().service;
			const card = required((await f.issue())[0]);
			const request = press(card);
			const busy = barrier(),
				started = barrier(),
				finish = barrier();
			const occupied = f.queue.run(f.key, () => busy.promise);
			f.state.effect = async () => {
				started.resolve();
				await finish.promise;
			};
			try {
				await owner.decide(sam, request);
				if (phase === "dispatched") {
					busy.resolve();
					await started.promise;
				}
				const current = required(await peer.read(sam, card.ref));
				expect(current.phase).toBe(phase);
				const observed = {
					read: current.target,
					control: await peer.control(sam, card),
					list: (await peer.list(sam)).map((c) => c.target),
					replayed: (await peer.decide(sam, request))?.target,
					stop: (await peer.stop(sam, stop(card)))?.phase,
				};
				expect(observed).toEqual({
					read: undefined,
					control: undefined,
					list: [],
					replayed: undefined,
					stop: undefined,
				});
				expect((await owner.control(sam, card))?.target).toBe(card.target);
				expect((await owner.read(sam, card.ref))?.phase).toBe(phase);
				expect((await owner.stop(sam, stop(card)))?.phase).toBe(
					phase === "queued" ? "stopped" : "stopping",
				);
				if (phase === "dispatched")
					expect(f.effects[0]?.turn.signal?.aborted).toBe(true);
			} finally {
				busy.resolve();
				finish.resolve();
				await occupied;
				await f.drain();
			}
			expect(f.effects).toHaveLength(phase === "queued" ? 0 : 1);
			expect((await peer.read(sam, card.ref))?.phase).toBe("stopped");
		});
	test("a Stop-only reader can discover the exact control without receiving an approval view", async () => {
		const f = await fixture();
		const api = f.service();
		const card = required((await f.issue())[0]);
		const { ref, generation } = card;
		f.state.canDecide = false;
		expect(await api.read(ada, ref)).toBeUndefined();
		expect(await api.list(ada)).toEqual([]);
		expect(await api.decide(ada, press(card, "decline"))).toBeUndefined();
		const control = await api.control?.(ada, { ref, generation });
		expect(control).toEqual({ target: required(card.target) });
		expect(
			await api.control(ada, { ref, generation: crypto.randomUUID() }),
		).toBeUndefined();
		f.state.canStop = false;
		expect(await api.control(ada, card)).toBeUndefined();
		f.state.canStop = true;
		const stopped = await api.stop(ada, {
			ref,
			generation,
			requestId: crypto.randomUUID(),
			target: required(control).target,
		});
		expect(stopped?.phase).toBe("cancelled");
		expect(stopped).not.toHaveProperty("message");
		expect(await api.control(ada, card)).toBeUndefined();
	});
	test("superseding the occurrence aborts its grace wait, not the origin", async () => {
		const f = await fixture();
		const entered = barrier(),
			resume = barrier();
		let waiting: AbortSignal | undefined;
		f.state.grace = async (_, signal) => {
			waiting = signal;
			entered.resolve();
			await resume.promise;
			return undefined;
		};
		const staged = f.stage(1, true);
		await entered.promise;
		f.state.withdraw.abort();
		const aborted = waiting?.aborted;
		resume.resolve();
		await (await staged).commit();
		expect(aborted).toBe(true);
		expect(await f.service().list(sam)).toEqual([]);
	});
	test("withdrawal of one native handoff leaves its staged sibling intact", async () => {
		const f = await fixture();
		const withdraw = new AbortController();
		let i = 0;
		const closed: string[] = [];
		f.state.grace = async () => {
			const prompt = `p:${++i}`;
			return {
				prompt,
				expiresAt: Date.now() + 60000,
				...(i === 1 ? { withdraw: withdraw.signal } : {}),
				published() {},
				close() {
					closed.push(prompt);
				},
			};
		};
		const origin = await f.stage(2, true);
		withdraw.abort();
		expect(await f.runtime().hasHeldActions(f.key)).toBe(true);
		await origin.commit();
		expect((await f.service().list(sam)).map((c) => c.prompt)).toEqual(["p:2"]);
		expect(closed).toEqual(["p:1"]);
	});
	test("the last sibling lookup can revoke an earlier view through the live rule alone", async () => {
		const f = await fixture();
		const api = f.service();
		await f.issue(2);
		let reads = 0;
		f.state.check = async (e) => {
			if (e.kind === "read" && ++reads === 2) f.state.named = async () => [];
		};
		expect(await api.list(sam)).toEqual([]);
	});
	test("an unavailable lookup does not discard another authorized view", async () => {
		const f = await fixture();
		const [first, other] = await f.issue(2);
		f.state.check = async (e) => {
			if (e.kind === "read" && e.key?.ref === first?.ref)
				throw new Error("lookup unavailable");
		};
		expect((await f.service().list(sam)).map((c) => c.ref)).toEqual([
			required(other).ref,
		]);
	});
	test("a pending list drops a sibling already approved behind another turn", async () => {
		const f = await fixture();
		const api = f.service();
		const cards = await f.issue(2);
		let reads = 0;
		const waiting = barrier(),
			resume = barrier(),
			busy = barrier();
		const occupied = f.queue.run(f.key, () => busy.promise);
		f.state.check = async (e) => {
			if (e.kind === "read" && ++reads === 2) {
				waiting.resolve();
				await resume.promise;
			}
		};
		const [first, other] = cards.sort((a, b) => a.ref.localeCompare(b.ref));
		const list = api.list(sam);
		try {
			await waiting.promise;
			expect((await api.decide(sam, press(required(first))))?.phase).toBe(
				"queued",
			);
			resume.resolve();
			expect((await list).map((c) => c.ref)).toEqual([required(other).ref]);
		} finally {
			resume.resolve();
			busy.resolve();
			await occupied;
			await f.drain();
		}
	});
});

describeDb("managed admissions with a two-connection pool", () => {
	const fixture = managedFixture(2);
	async function cold() {
		const f = await fixture();
		const cards = await f.issue(2);
		f.restart();
		for (const migration of PendingConfirmationStore.migrations())
			await migration.up(f.sql);
		const store = await PendingConfirmationStore.attach(f.sql);
		f.confirmations.load = (key) => store.load(key);
		f.state.check = async (_, tx) => {
			// Bound any regression rather than strand a test with all connections checked out.
			await tx.unsafe(
				"SET LOCAL idle_in_transaction_session_timeout = '900ms'",
			);
		};
		return { f, first: required(cards[0]), other: required(cards[1]) };
	}
	test("direct approval after restart restores the real PostgreSQL gate without prewarming", async () => {
		const { f, first } = await cold();
		expect((await f.service().decide(sam, press(first)))?.phase).toBe("queued");
		await f.drain();
		expect(f.effects).toHaveLength(1);
	});
	test("concurrent cold reads and live rules can query the pool while a sibling waits", async () => {
		const { f, first, other } = await cold();
		const api = f.service();
		await api.read(sam, first.ref);
		const busy = barrier();
		const occupied = f.queue.run(f.key, () => busy.promise);
		try {
			await api.decide(sam, press(first));
			const peer = f.peer().service;
			f.state.conversation = async () => {
				await f.sql`SELECT 1`;
			};
			f.state.named = async () => {
				const [row] = await f.sql`SELECT ${sam.principalId}::text AS id`;
				return [row.id];
			};
			const [read, list] = await Promise.all([
				peer.read(sam, other.ref),
				peer.list(sam),
			]);
			expect(read?.phase).toBe("open");
			expect(list.map((c) => c.ref)).toEqual([other.ref]);
			expect((await api.read(sam, first.ref))?.phase).toBe("queued");
		} finally {
			busy.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(1);
	});
});
