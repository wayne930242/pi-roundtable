// The replay driver copies this file next to the real Pi, queue and SQL fixtures.
import { expect, test } from "bun:test";
import {
	delay,
	guard,
	latch,
	pair,
	prompts,
	rejectCommit,
} from "./fixtures.mjs";
import { describeDb } from "./src/core/testing/database.ts";
import {
	commitReplies,
	managedFixture,
	press,
	required,
	sam,
	stop,
} from "./src/core/testing/managed-fixture.ts";

async function pins(f, card) {
	const rows =
		await f.sql`SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted AND objsubid=1
 AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
 AND classid=((hashtextextended(${card.ref},359)>>32)&4294967295)::oid
 AND objid=(hashtextextended(${card.ref},359)&4294967295)::oid`;
	return rows.length;
}
function blocked(f, card) {
	const release = latch(),
		occupied = f.queue.run(f.key, () => release.promise);
	return async () => {
		release.resolve();
		await occupied;
		await f.drain();
		// The adapter can finish after drain. Wait for this exact lock only in
		// cleanup and the released controls; never unblock a measured wait.
		await f.runtime().hasHeldActions(f.key);
		await f.sql.begin(async (tx) => {
			await tx`SET LOCAL lock_timeout = '3s'`;
			await tx`SELECT pg_advisory_xact_lock(hashtextextended(${card.ref},359))`;
		});
	};
}
function observeQueue(f) {
	let signal;
	f.state.enqueue = async (call, _request, current, run) => {
		signal = current;
		await f.queue.run(call.session, run);
	};
	return () => required(signal).aborted;
}
const phases = {
	stop: "stopped",
	withdraw: "withdrawn",
	expiry: "expired",
	reset: "stale",
};
describeDb("queued terminal ownership, two slots", () => {
	const make = managedFixture(2);
	for (const control of [false, true]) {
		test(`default queue: exact Stop retry ${control ? "after" : "before"} release`, async () => {
			const f = await make(),
				api = f.service(),
				peer = f.peer().service;
			const [a, b] = await f.issue(2),
				command = stop(a),
				drain = blocked(f, a);
			let notices = 0,
				receipt,
				actual;
			try {
				const decision = await api.decide(sam, press(a));
				expect(decision?.phase).toBe("queued");
				expect(await pins(f, a)).toBe(1);
				receipt = await api.stop(sam, command);
				expect(receipt).toMatchObject({
					phase: "stopped",
					decision: decision.decision,
				});
				if (control) await drain();
				expect((await api.read(sam, a.ref))?.phase).toBe("stopped");
				expect((await peer.read(sam, b.ref))?.phase).toBe("open");
				expect((await peer.list(sam)).map((c) => c.ref)).toEqual([b.ref]);
				const remote = await peer.stop(sam, command, () => notices++);
				if (remote) expect(remote).toEqual(receipt);
				actual = {
					pins: await pins(f, a),
					retry: remote?.phase ?? "none",
					notices,
				};
			} finally {
				await drain();
			}
			expect(await pins(f, a)).toBe(0);
			expect(await peer.stop(sam, command)).toEqual(receipt);
			expect(f.effects).toHaveLength(0);
			pair(
				"default",
				control,
				actual,
				{ pins: 1, retry: "none", notices: 1 },
				{ pins: 0, retry: "stopped", notices: 0 },
			);
		});
		for (const [event, phase] of Object.entries(phases))
			test(`${event}: pin ${control ? "after" : "before"} release`, async () => {
				const f = await make(true, true),
					api = f.service(),
					aborted = observeQueue(f);
				const closed = latch();
				let closes = 0;
				f.state.grace = async () => ({
					prompt: "native:queue",
					expiresAt: Date.now() + (event === "expiry" ? 1200 : 60000),
					published() {},
					close() {
						closes++;
						closed.resolve();
					},
				});
				const [card] = await f.issue(1, true),
					drain = blocked(f, card);
				let actual;
				try {
					const queued = await api.decide(sam, press(card));
					expect(queued?.phase).toBe("queued");
					expect(aborted()).toBe(false);
					expect(await pins(f, card)).toBe(1);
					if (event === "stop")
						expect((await api.stop(sam, stop(card)))?.phase).toBe("stopped");
					if (event === "withdraw") f.state.withdraw.abort();
					if (event === "reset") await f.runtime().startFresh(f.key);
					// For expiry wait for the actual timer, not an estimated timeout.
					await closed.promise;
					expect(aborted()).toBe(true);
					if (control) await drain();
					expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
					const view = await api.read(sam, card.ref);
					const [row] =
						await f.sql`SELECT phase, dispatched FROM approval_operations WHERE ref=${card.ref}`;
					expect(row).toMatchObject({ phase, dispatched: false });
					if (view)
						expect(view).toMatchObject({ phase, decision: queued.decision });
					actual = {
						phase: row.phase,
						aborted: aborted(),
						pins: await pins(f, card),
					};
				} finally {
					await drain();
				}
				expect([
					await pins(f, card),
					f.effects.length,
					closes,
					f.state.declines,
				]).toEqual([0, 0, 1, 0]);
				pair(
					event,
					control,
					actual,
					{ phase, aborted: true, pins: 1 },
					{ phase, aborted: true, pins: 0 },
				);
			});
	}
	test("a started tool retains its pin through settlement", async () => {
		const f = await make(),
			api = f.service(),
			[card] = await f.issue();
		const started = latch(),
			resume = latch();
		f.state.effect = async () => {
			started.resolve();
			await resume.promise;
		};
		try {
			await api.decide(sam, press(card));
			await started.promise;
			expect((await api.stop(sam, stop(card)))?.phase).toBe("stopping");
			expect(f.effects[0].turn.signal.aborted).toBe(true);
			expect(await pins(f, card)).toBe(1);
		} finally {
			resume.resolve();
			await f.drain();
		}
		expect((await api.read(sam, card.ref))?.phase).toBe("stopped");
		expect([f.effects.length, await pins(f, card)]).toEqual([1, 0]);
		guard("running", "one effect, abort delivered, pinned until settlement");
	});
});

describeDb("native prompt lifetime", () => {
	const make = managedFixture();
	test("a committed row is not proof that the signal was delivered", async () => {
		const f = await make(true, true),
			api = f.service(),
			peer = f.peer().service,
			aborted = observeQueue(f);
		const [card] = await f.issue(),
			command = stop(card),
			drain = blocked(f, card);
		using hook = commitReplies(f.sql);
		const { committed, resume } = delay(f, hook, command);
		await api.decide(sam, press(card));
		const first = api.stop(sam, command);
		try {
			await committed;
			let notices = 0;
			expect((await api.read(sam, card.ref))?.phase).toBe("stopped");
			expect(await peer.stop(sam, command, () => notices++)).toBeUndefined();
			expect([notices, aborted(), await pins(f, card)]).toEqual([1, false, 1]);
			const local = await api.stop(sam, stop(card));
			expect([local?.phase, aborted()]).toEqual(["stopped", true]);
			resume();
			expect(await first).toEqual(local);
		} finally {
			resume();
			await first;
			await drain();
		}
		expect([f.effects.length, await pins(f, card)]).toEqual([0, 0]);
		guard(
			"overlap",
			"no peer receipt before abort; owner retry signals before returning",
		);
	});
	for (const control of [false, true]) {
		test(`Stop before attachment: check ${control ? "after" : "before"} release`, async () => {
			const f = await make(true, true),
				api = f.service(),
				aborted = observeQueue(f);
			const [card] = await f.issue(),
				request = press(card),
				drain = blocked(f, card);
			using hook = commitReplies(f.sql);
			const { committed, resume } = delay(f, hook, request);
			const deciding = api.decide(sam, request);
			let actual;
			try {
				await committed;
				expect(await pins(f, card)).toBe(1);
				expect((await api.stop(sam, stop(card)))?.phase).toBe("stopped");
				resume();
				expect((await deciding)?.target).toBeUndefined();
				expect(aborted()).toBe(true);
				if (control) await drain();
				expect((await api.read(sam, card.ref))?.phase).toBe("stopped");
				actual = { signal: aborted(), pins: await pins(f, card) };
			} finally {
				resume();
				await deciding;
				await drain();
			}
			expect([f.effects.length, await pins(f, card)]).toEqual([0, 0]);
			pair(
				"early",
				control,
				actual,
				{ signal: true, pins: 1 },
				{ signal: true, pins: 0 },
			);
		});
		test(`discard ${control ? "before commit" : "during publication reply"} with a withdrawn sibling`, async () => {
			const f = await make(),
				{ records } = prompts(f);
			const origin = await f.stage(2, true);
			const phases = async () =>
				(
					await f.sql`SELECT phase FROM approval_operations WHERE scope_id=${f.key}`
				).map((r) => r.phase);
			records[1].local.abort();
			if (control) origin.discard();
			else {
				using hook = commitReplies(f.sql);
				const { committed, resume } = delay(f, hook);
				const publishing = origin.commit();
				try {
					await committed;
					expect(await phases()).toEqual(["open"]);
					expect(records.map((r) => r.keys.length)).toEqual([0, 0]);
					origin.discard();
					expect(records.map((r) => r.closes)).toEqual([1, 1]);
				} finally {
					resume();
					await publishing;
				}
			}
			expect(await phases()).toEqual(control ? [] : ["withdrawn"]);
			expect(await f.service().list(sam)).toEqual([]);
			expect(records.map((r) => r.keys.length)).toEqual([0, 0]);
			expect(f.effects).toHaveLength(0);
			pair(
				"pending",
				control,
				records.map((r) => r.closes),
				[1, 2],
				[1, 1],
			);
		});
		for (const action of ["discard", "fresh", "dispose", "sibling", "batch"])
			test(`${action} ${control ? "after commit resolves" : "during refresh"}`, async () => {
				const f = await make(),
					{ records, published } = prompts(f);
				const sibling = action === "sibling";
				const batch = action === "batch";
				const origin = await f.stage(sibling || batch ? 2 : 1, true);
				if (sibling) records[1].local.abort();
				const active = records[0];
				let resolved = false;
				const publishing = origin.commit().then(() => {
					resolved = true;
				});
				if (control) await publishing;
				else await published;
				expect(resolved).toBe(control);
				if (action === "dispose") f.restart();
				else if (action === "fresh") await f.runtime().startFresh(f.key);
				else origin.discard();
				await publishing;
				expect(active.keys).toHaveLength(1);
				if (sibling) expect(records[1].keys).toEqual([]);
				if (batch) expect(records[1].keys).toHaveLength(1);
				const before = records.map((r) => r.closes);
				const cards = await f.service().list(sam);
				const live = action === "discard" || sibling || batch;
				expect(cards).toHaveLength(batch ? 2 : live ? 1 : 0);
				if (live) {
					for (const item of cards)
						expect(item).toMatchObject(
							required(records.find((r) => r.prompt === item.prompt)).keys[0],
						);
					const chosen = required(
						cards.find((c) => c.ref === active.keys[0].ref),
					);
					expect((await f.service().decide(sam, press(chosen)))?.phase).toBe(
						"queued",
					);
					await f.drain();
					expect((await f.service().read(sam, chosen.ref))?.phase).toBe(
						"succeeded",
					);
				}
				f.restart();
				const actual = {
					before,
					total: records.map((r) => r.closes),
					effects: f.effects.length,
				};
				pair(
					action,
					control,
					actual,
					{
						before: sibling ? [1, 2] : records.map(() => (live ? 1 : 2)),
						total: records.map(() => 2),
						effects: live ? 1 : 0,
					},
					{
						before: sibling ? [0, 1] : records.map(() => (live ? 0 : 1)),
						total: records.map(() => 1),
						effects: live ? 1 : 0,
					},
				);
			});
	}
	for (const kind of ["rollback", "abandon"])
		test(`staged siblings: ${kind}`, async () => {
			const f = await make(),
				{ records } = prompts(f);
			const origin = await f.stage(2, true);
			if (kind === "rollback") {
				rejectCommit(f, "publish");
				await expect(origin.commit()).rejects.toMatchObject({ errno: "23503" });
			}
			origin.discard();
			origin.discard();
			expect(
				await f.sql`SELECT ref FROM approval_operations WHERE scope_id=${f.key}`,
			).toHaveLength(0);
			expect(await f.service().list(sam)).toEqual([]);
			expect(records.map((r) => [r.keys.length, r.closes])).toEqual([
				[0, 1],
				[0, 1],
			]);
			expect([f.effects.length, f.state.declines]).toEqual([0, 0]);
			guard(kind, "neither sibling published, one close each");
		});
	for (const action of ["read", "none", "passive", "retry", "late"])
		test(`delayed decline with ${action}`, async () => {
			const f = await make(),
				api = f.service(),
				{ records } = prompts(f, action !== "passive");
			const [card] = await f.issue(1, true),
				request = press(card, "decline"),
				record = records[0];
			using hook = commitReplies(f.sql);
			const { committed, resume } = delay(f, hook, request);
			const decision = api.decide(sam, request);
			try {
				await committed;
				if (action === "read" || action === "passive")
					expect((await api.read(sam, card.ref))?.phase).toBe("declined");
				if (action === "retry")
					expect((await api.decide(sam, press(card, "decline")))?.phase).toBe(
						"declined",
					);
				expect([
					record.closes,
					record.local.signal.aborted,
					f.state.declines,
				]).toEqual([
					action === "none" || action === "late" ? 0 : 1,
					action === "read" || action === "retry",
					0,
				]);
			} finally {
				resume();
				await decision;
			}
			const receipt = await decision;
			expect(receipt?.phase).toBe("declined");
			const actual = { closes: record.closes, callbacks: f.state.declines };
			f.state.check = async () => {};
			for (const repeat of [request, press(card, "decline"), press(card)])
				expect((await api.decide(sam, repeat))?.decision).toEqual(
					receipt.decision,
				);
			expect([record.closes, f.state.declines, f.effects.length]).toEqual([
				1,
				actual.callbacks,
				0,
			]);
			if (action === "passive") {
				expect(actual.callbacks).toBe(1);
				guard(action, "observer close without abort preserves callback");
			} else
				pair(
					action === "retry" || action === "late" ? "retry" : "decline",
					action === "none" || action === "late",
					actual,
					{ closes: 1, callbacks: 0 },
					{ closes: 1, callbacks: 1 },
				);
		});
	test("rollback and Stop do not notify", async () => {
		const f = await make(),
			api = f.service(),
			{ records } = prompts(f, true);
		const [card] = await f.issue(1, true),
			request = press(card, "decline");
		rejectCommit(f, "decide");
		await expect(api.decide(sam, request)).rejects.toMatchObject({
			errno: "23503",
		});
		expect((await api.read(sam, card.ref))?.phase).toBe("open");
		expect([records[0].closes, f.state.declines]).toEqual([0, 0]);
		const command = stop(card);
		expect((await api.stop(sam, command))?.phase).toBe("cancelled");
		await api.stop(sam, command);
		await api.decide(sam, request);
		expect([records[0].closes, f.state.declines, f.effects.length]).toEqual([
			1, 0, 0,
		]);
		guard(
			"cancel",
			"failed decline leaves card open; Stop and retries never notify",
		);
	});
});
