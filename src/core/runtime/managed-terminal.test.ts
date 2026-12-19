import { expect, test } from "bun:test";
import { describeDb } from "../testing/database.ts";
import {
	ada,
	commitReplies,
	managedFixture,
	press,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";

type Fixture = Awaited<ReturnType<ReturnType<typeof managedFixture>>>;
const latch = () => Promise.withResolvers<void>();

function delay(f: Fixture, requestId?: string) {
	const hook = commitReplies(f.sql);
	const committed = latch(),
		resume = latch();
	f.state.check = async (event, tx) => {
		if (requestId ? event.requestId === requestId : event.kind === "publish")
			hook.replies.set(tx, async () => {
				f.state.check = async () => {};
				committed.resolve();
				await resume.promise;
			});
	};
	return {
		committed: committed.promise,
		resume: () => resume.resolve(),
		[Symbol.dispose]: () => hook[Symbol.dispose](),
	};
}

async function pins(f: Fixture, ref: string) {
	const rows =
		await f.sql`SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted
		AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND objsubid=1
		AND classid=((hashtextextended(${ref},359)>>32)&4294967295)::oid
		AND objid=(hashtextextended(${ref},359)&4294967295)::oid`;
	return rows.length;
}

describeDb("terminal queue claims", () => {
	const make = managedFixture(2);
	for (const action of ["stop", "withdraw", "reset", "expiry"] as const)
		test(`${action} retires the exact waiting claim, not its sibling`, async () => {
			const f = await make(true, true),
				api = f.service(),
				peer = f.peer().service;
			const blocker = latch(),
				closed = latch(),
				withdraw = new AbortController();
			const signals = new Map<string, AbortSignal>();
			f.state.enqueue = async (call, id, signal, run) => {
				signals.set(id, signal);
				await f.queue.run(call.session, run);
			};
			f.state.grace = async () => ({
				prompt: "native:a",
				expiresAt: Date.now() + (action === "expiry" ? 1200 : 60000),
				withdraw: withdraw.signal,
				published() {},
				close() {
					closed.resolve();
				},
			});
			const card = required((await f.issue(1, true))[0]);
			const other = required((await f.issue()).find((c) => c.ref !== card.ref));
			const a = press(card),
				b = press(other),
				command = stop(card);
			const occupied = f.queue.run(f.key, () => blocker.promise);
			try {
				await api.decide(sam, a);
				await api.decide(sam, b);
				expect([await pins(f, card.ref), await pins(f, other.ref)]).toEqual([
					1, 1,
				]);
				const receipt =
					action === "stop" ? await api.stop(sam, command) : undefined;
				if (action === "withdraw") withdraw.abort();
				if (action === "reset") await f.runtime().startFresh(f.key);
				await closed.promise;
				expect(required(signals.get(a.requestId)).aborted).toBe(true);
				expect(required(signals.get(b.requestId)).aborted).toBe(
					action === "reset",
				);
				const [row] =
					await f.sql`SELECT phase FROM approval_operations WHERE ref=${card.ref}`;
				expect(row.phase).toBe(
					{
						stop: "stopped",
						reset: "stale",
						withdraw: "withdrawn",
						expiry: "expired",
					}[action],
				);
				expect([await pins(f, card.ref), await pins(f, other.ref)]).toEqual([
					0,
					action === "reset" ? 0 : 1,
				]);
				if (action === "stop") {
					expect(receipt?.phase).toBe("stopped");
					expect(await peer.stop(sam, command)).toEqual(receipt);
				}
			} finally {
				blocker.resolve();
				await occupied;
				await f.drain();
			}
			expect(f.effects).toHaveLength(action === "reset" ? 0 : 1);
		});
});

describeDb("Stop commit and signal delivery", () => {
	const make = managedFixture();
	for (const timing of ["before attachment", "queue returns before reply"])
		test(`${timing}: a peer receipt never outruns the exact abort`, async () => {
			const f = await make(true, true),
				api = f.service(),
				peer = f.peer().service;
			const card = required((await f.issue())[0]);
			const request = press(card),
				command = stop(card);
			const early = timing === "before attachment";
			const release = latch();
			const busy = f.queue.run(f.key, () => release.promise);
			let signal: AbortSignal | undefined;
			f.state.enqueue = async (call, _id, current, run) => {
				signal = current;
				await f.queue.run(call.session, run);
			};
			using wait = delay(f, early ? request.requestId : command.requestId);
			const decision = api.decide(sam, request);
			const occupied = latch(),
				resume = latch();
			let reader: Promise<unknown> | undefined;
			if (early) await wait.committed;
			else {
				await decision;
				// Keep the queue's backend busy so Stop receives its delayed reply
				// on another lane. The original backend can then unlock independently.
				const check = f.state.check;
				f.state.check = async (event, tx) => {
					if (event.kind === "read") {
						occupied.resolve();
						await resume.promise;
					} else await check(event, tx);
				};
				reader = api.read(sam, card.ref);
				await occupied.promise;
			}
			const stopping = api.stop(sam, command);
			try {
				await wait.committed;
				resume.resolve();
				await reader;
				if (early) {
					expect((await stopping)?.phase).toBe("stopped");
					expect(signal).toBeUndefined();
				} else {
					expect(signal?.aborted).toBe(false);
					expect(await peer.stop(sam, command)).toBeUndefined();
					release.resolve();
					await f.drain();
					const remote = await peer.stop(sam, command);
					if (remote) expect(signal?.aborted).toBe(true);
				}
				wait.resume();
				await decision;
				const receipt = await stopping;
				expect(signal?.aborted).toBe(true);
				expect(await peer.stop(sam, command)).toEqual(receipt);
				expect(await pins(f, card.ref)).toBe(0);
			} finally {
				wait.resume();
				release.resolve();
				resume.resolve();
				await Promise.all([decision, stopping, busy, reader]);
				await f.drain();
			}
			expect(f.effects).toHaveLength(0);
		});
});

function native(f: Fixture, selfAbort: boolean | "deferred" = true) {
	const published = latch();
	const records: {
		local: AbortController;
		signal: AbortSignal;
		keys: string[];
		closes: number;
	}[] = [];
	f.state.grace = async (_, signal) => {
		const local = new AbortController(),
			keys: string[] = [];
		const record = { local, signal, keys, closes: 0 };
		records.push(record);
		return {
			prompt: `native:${records.length}`,
			expiresAt: Date.now() + 60000,
			withdraw: local.signal,
			published(key) {
				keys.push(key.ref);
				published.resolve();
			},
			close() {
				record.closes++;
				if (selfAbort === "deferred") queueMicrotask(() => local.abort());
				else if (selfAbort) local.abort();
			},
		};
	};
	return { records, published: published.promise };
}

describeDb("native prompt ownership", () => {
	const make = managedFixture();
	for (const when of ["late reply", "discard", "reset", "dispose", "resolved"])
		test(`${when}: hand off only the live prompt and close each sibling once`, async () => {
			const f = await make(),
				{ records, published } = native(f);
			const origin = await f.stage(2, true);
			const live = required(records[0]),
				sibling = required(records[1]);
			sibling.local.abort();
			using wait = delay(f);
			const publishing = origin.commit();
			try {
				await wait.committed;
				if (when === "late reply") origin.discard();
				else {
					wait.resume();
					if (when === "resolved") await publishing;
					else await published;
					if (when === "reset") await f.runtime().startFresh(f.key);
					else if (when === "dispose") f.restart();
					else origin.discard();
				}
			} finally {
				wait.resume();
				await publishing;
			}
			origin.discard();
			expect(sibling.keys).toEqual([]);
			expect(sibling.closes).toBe(1);
			const cards = await f.service().list(sam);
			if (when === "discard" || when === "resolved") {
				expect([
					live.closes,
					live.signal.aborted,
					live.local.signal.aborted,
				]).toEqual([0, false, false]);
				expect(cards.map((c) => c.ref)).toEqual(live.keys);
				await f.service().decide(sam, press(required(cards[0])));
				await f.drain();
				expect(f.effects).toHaveLength(1);
			} else {
				expect(cards).toEqual([]);
				expect(live.keys).toHaveLength(when === "late reply" ? 0 : 1);
				expect(f.effects).toHaveLength(0);
			}
			f.restart();
			expect(records.map((r) => r.closes)).toEqual([1, 1]);
		});
	test("discard from the first publication cannot reclaim it or publish the remaining sibling", async () => {
		const f = await make();
		const closed: string[] = [],
			issued: string[] = [];
		const signals: AbortSignal[] = [];
		f.state.grace = async (_, signal) => {
			const prompt = `native:${signals.push(signal)}`;
			return {
				prompt,
				expiresAt: Date.now() + 60000,
				published() {
					issued.push(prompt);
					origin.discard();
				},
				close() {
					closed.push(prompt);
				},
			};
		};
		const origin = await f.stage(2, true);
		await origin.commit();
		expect(issued).toEqual(["native:1"]);
		expect(closed).toEqual(["native:2"]);
		expect(signals[0]?.aborted).toBe(false);
		const cards = await f.service().list(sam);
		expect(cards.map((c) => c.prompt)).toEqual(issued);
		await f.service().stop(sam, stop(required(cards[0])));
		expect(closed).toEqual(["native:2", "native:1"]);
	});
	test("a sibling withdrawn during the publication reply never receives a key", async () => {
		const f = await make(),
			{ records } = native(f);
		const origin = await f.stage(2, true);
		using wait = delay(f);
		const publishing = origin.commit();
		try {
			await wait.committed;
			required(records[1]).local.abort();
		} finally {
			wait.resume();
			await publishing;
		}
		origin.discard();
		expect(records.map((r) => [r.closes, r.keys.length])).toEqual([
			[0, 1],
			[1, 0],
		]);
		expect((await f.service().list(sam)).map((c) => c.ref)).toEqual(
			required(records[0]).keys,
		);
	});
	for (const scenario of ["refresh", "later sibling", "peer cancellation"])
		test(`rejected post-commit withdrawal: ${scenario}`, async () => {
			const f = await make(),
				api = f.service(),
				{ records } = native(f);
			const origin = await f.stage(scenario === "later sibling" ? 3 : 2, true);
			// Reject new withdrawals only; earlier fixtures share this table.
			await f.sql`ALTER TABLE approval_operations ADD CONSTRAINT reject_second_withdrawal
				CHECK (phase <> 'withdrawn' OR binding::jsonb #>> '{payload,prompt}' <> 'native:2') NOT VALID`;
			const reads: ReturnType<typeof api.list>[] = [];
			const unwatch = api.watch(() => {
				// In the peer case, no observer should help the publisher retire the prompt.
				if (scenario === "refresh") reads.push(api.list(sam));
			});
			using wait = delay(f);
			try {
				const publishing = origin.commit();
				try {
					await wait.committed;
					for (const sibling of records.slice(1)) sibling.local.abort();
					if (scenario === "peer cancellation") {
						const [first] =
							await f.sql`SELECT ref, generation, control_id AS target
							FROM approval_operations WHERE scope_id=${f.key}
							AND binding::jsonb #>> '{payload,prompt}'='native:1'`;
						expect((await f.peer().service.stop(sam, stop(first)))?.phase).toBe(
							"cancelled",
						);
					}
				} finally {
					wait.resume();
					await expect(publishing).rejects.toMatchObject({ errno: "23514" });
				}
			} finally {
				unwatch();
				await f.sql`ALTER TABLE approval_operations DROP CONSTRAINT reject_second_withdrawal`;
			}
			const refreshed = await Promise.all(reads);
			origin.discard();
			await expect(origin.commit()).rejects.toThrow(
				"Invalid approval operation",
			);
			const live = required(records[0]);
			const cancelled = scenario === "peer cancellation";
			expect(live.keys).toHaveLength(1);
			expect(live.closes).toBe(Number(cancelled));
			for (const sibling of records.slice(1)) {
				expect(sibling.keys).toEqual([]);
				expect(sibling.closes).toBe(1);
			}
			const rows: { ref: string; generation: string; phase: string }[] =
				await f.sql`SELECT ref, generation, phase FROM approval_operations
				WHERE scope_id=${f.key} ORDER BY binding::jsonb #>> '{payload,prompt}'`;
			expect(rows.map((row) => row.phase)).toEqual([
				cancelled ? "cancelled" : "open",
				"open",
				...(scenario === "later sibling" ? ["withdrawn"] : []),
			]);
			const { ref, generation } = required(rows[1]);
			expect(await api.read(sam, ref)).toBeUndefined();
			expect(
				await api.decide(sam, {
					ref,
					generation,
					choice: "approve",
					requestId: crypto.randomUUID(),
				}),
			).toBeUndefined();
			expect(await api.list(ada)).toEqual([]);
			const cards = await api.list(sam);
			expect(cards.map((c) => c.ref)).toEqual(cancelled ? [] : live.keys);
			expect(f.effects).toHaveLength(0);
			if (scenario === "refresh") {
				expect(refreshed).toContainEqual(cards);
				const request = press(required(cards[0]));
				await api.decide(sam, request);
				await f.drain();
				expect((await api.decide(sam, request))?.phase).toBe("succeeded");
				await f.drain();
			}
			f.restart();
			expect(f.effects).toHaveLength(Number(scenario === "refresh"));
			expect(records.map((r) => r.closes)).toEqual(records.map(() => 1));
		});
	test("a failed presenter cannot leave a usable prompt if its withdrawal fails", async () => {
		const f = await make(),
			api = f.service();
		let closes = 0;
		f.state.grace = async () => ({
			prompt: "native:broken",
			expiresAt: Date.now() + 60000,
			published() {
				throw new Error("native handoff refused");
			},
			close() {
				closes++;
			},
		});
		const origin = await f.stage(1, true);
		await f.sql.unsafe(
			`CREATE FUNCTION fail_withdraw() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'lost withdrawal'; END; $$ LANGUAGE plpgsql`,
		);
		await f.sql.unsafe(
			`CREATE TRIGGER lose_withdraw BEFORE UPDATE ON approval_operations FOR EACH ROW WHEN (NEW.phase = 'withdrawn') EXECUTE FUNCTION fail_withdraw()`,
		);
		try {
			await origin.commit();
			const [row] =
				await f.sql`SELECT ref, generation FROM approval_operations WHERE scope_id=${f.key}`;
			expect(await api.list(sam)).toEqual([]);
			expect(await api.read(sam, row.ref)).toBeUndefined();
			expect(await api.decide(sam, press(row))).toBeUndefined();
			expect(closes).toBe(1);
		} finally {
			await f.sql.unsafe("DROP TRIGGER lose_withdraw ON approval_operations");
			await f.sql.unsafe("DROP FUNCTION fail_withdraw()");
		}
		await f.drain();
		f.restart();
		expect([closes, f.effects.length]).toEqual([1, 0]);
	});
	test("losing the publication reply cannot expose or close a sibling twice", async () => {
		const f = await make(),
			{ records } = native(f);
		const origin = await f.stage(2, true);
		using hook = commitReplies(f.sql);
		f.state.check = async (e, tx) => {
			if (e.kind === "publish")
				hook.replies.set(tx, async () => {
					throw new Error("lost publication");
				});
		};
		await expect(origin.commit()).rejects.toThrow("lost publication");
		origin.discard();
		expect(await f.service().list(sam)).toEqual([]);
		expect(records.map((r) => [r.closes, r.keys])).toEqual([
			[1, []],
			[1, []],
		]);
		expect(f.effects).toHaveLength(0);
	});
});

describeDb("confirmed decline writer", () => {
	const make = managedFixture();
	for (const action of [
		"none",
		"read",
		"list",
		"held",
		"publish",
		"peer",
		"retry",
		"opposite",
		"withdraw",
		"later withdrawal",
		"deferred abort",
		"supersede",
		"revoke",
		"audience",
		"source",
		"lost reply",
	])
		test(`${action}: only an eligible, confirmed writer notifies, never the observer`, async () => {
			const f = await make(),
				api = f.service(),
				{ records } = native(
					f,
					action === "deferred abort"
						? "deferred"
						: action !== "later withdrawal" && action !== "audience",
				);
			const card = required((await f.issue(1, true))[0]),
				record = required(records[0]);
			const other = action === "publish" ? await f.stage(1, true) : undefined;
			const request = press(card, "decline");
			if (action === "lost reply") {
				using hook = commitReplies(f.sql);
				f.state.check = async (event, tx) => {
					if (event.kind === "decide")
						hook.replies.set(tx, async () => {
							throw new Error("uncertain");
						});
				};
				await expect(api.decide(sam, request)).rejects.toThrow("uncertain");
			} else {
				using wait = delay(f, request.requestId);
				const decision = api.decide(sam, request);
				try {
					await wait.committed;
					if (action === "withdraw") record.local.abort();
					if (action === "list" || action === "deferred abort")
						expect(await api.list(sam)).toEqual([]);
					else if (action === "held")
						expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
					else if (action === "peer")
						expect(await f.peer().service.list(sam)).toEqual([]);
					else if (other) await other.commit();
					else if (action === "retry" || action === "opposite")
						expect(
							(
								await api.decide(
									sam,
									action === "retry" ? request : press(card),
								)
							)?.phase,
						).toBe("declined");
					else if (action !== "none")
						expect((await api.read(sam, card.ref))?.phase).toBe("declined");
					if (action === "later withdrawal") record.local.abort();
					if (action === "supersede") f.state.withdraw.abort();
					if (action === "revoke") f.state.allowed = false;
					if (action === "audience") f.state.named = async () => [];
					if (action === "source") f.state.target = "replaced";
					const closed = action !== "peer" && action !== "none";
					expect([
						record.closes,
						record.local.signal.aborted,
						f.state.declines,
					]).toEqual([Number(closed), closed && action !== "audience", 0]);
				} finally {
					wait.resume();
					await decision;
				}
				const revoked = ["revoke", "audience", "source"].includes(action);
				expect((await decision)?.phase).toBe(revoked ? undefined : "declined");
			}
			const notify = [
				"none",
				"read",
				"list",
				"held",
				"publish",
				"peer",
				"retry",
				"opposite",
			].includes(action);
			f.state.check = async () => {};
			f.state.allowed = true;
			f.state.target = "box:a:1";
			f.state.named = async () => [sam.principalId];
			expect((await api.decide(sam, request))?.phase).toBe("declined");
			expect((await api.decide(sam, press(card)))?.phase).toBe("declined");
			expect([record.closes, f.state.declines, f.effects.length]).toEqual([
				1,
				Number(notify),
				0,
			]);
		});
});
