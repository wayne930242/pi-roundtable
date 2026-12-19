import { expect, test } from "bun:test";
import { describeDb } from "../testing/database.ts";
import {
	ada,
	managedFixture,
	press,
	requester,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";

describeDb("managed approvals in real Pi sessions", () => {
	const fixture = managedFixture();
	test("equal calls stage separately, one committed decision spends one registered invocation without speech or inference", async () => {
		const f = await fixture();
		const origin = await f.stage(2);
		expect(await f.runtime().hasHeldActions(f.key)).toBe(true);
		const api = f.service();
		expect(await api.list(sam)).toEqual([]);
		await origin.commit();
		const cards = await api.list(sam);
		expect(new Set(cards.map((c) => c.ref)).size).toBe(2);
		const first = required(cards[0]);
		const other = required(cards[1]);
		const history = await f.transcript();
		const counts = [f.state.models, f.state.judgments];
		const request = press(first);
		const responses = await Promise.all([
			api.decide(sam, request),
			api.decide(sam, request),
		]);
		expect(responses.map((x) => x?.decision?.choice)).toEqual([
			"approve",
			"approve",
		]);
		await f.drain();
		expect((await api.read(sam, first.ref))?.phase).toBe("succeeded");
		expect(f.effects).toHaveLength(1);
		expect(f.effects[0]).toMatchObject({
			items: ["a", "b"],
			turn: {
				speaker: requester,
				approvedBy: { principalId: "sam", speakerId: sam.id },
			},
		});
		expect(f.effects[0]?.ids).toHaveLength(1);
		expect(await api.decide(ada, press(other, "decline"))).toBeUndefined();
		await api.decide(sam, press(other, "decline"));
		expect(f.state.declines).toBe(1);
		expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
		expect(await f.transcript()).toEqual(history);
		expect([f.state.models, f.state.judgments]).toEqual(counts);
	});
	test("an owner's confirmed speech cannot release a managed hold; legacy hosts keep text approval", async () => {
		const f = await fixture();
		const [a, b] = await f.issue(2);
		await f.say(true);
		expect(f.effects).toHaveLength(0);
		expect((await f.service().list(sam)).map((c) => c.ref)).toEqual([
			required(a).ref,
			required(b).ref,
		]);
		// A new matching text hold would let the owner bypass either card.
		expect(f.runtime().pendingConfirmation(f.key)).toBeUndefined();
		await f.service().decide(sam, press(required(a), "decline"));
		await f.say(false);
		expect(f.runtime().pendingConfirmation(f.key)).toBeUndefined();
		const legacy = await fixture(false);
		expect(legacy.runtime().managedApprovals).toBeUndefined();
		await legacy.say(false);
		expect(await legacy.runtime().hasHeldActions(legacy.key)).toBe(true);
		await legacy.say(true);
		expect(legacy.effects).toHaveLength(1);
		expect(await legacy.runtime().hasHeldActions(legacy.key)).toBe(false);
	});
	test("Stop while the original turn waits for grace aborts that wait before any publication", async () => {
		const f = await fixture();
		const waiting = Promise.withResolvers<void>();
		const end = Promise.withResolvers<void>();
		let stopped = false;
		f.state.grace = async (_, signal) => {
			signal.addEventListener(
				"abort",
				() => {
					stopped = true;
					end.resolve();
				},
				{ once: true },
			);
			waiting.resolve();
			await end.promise;
			return undefined;
		};
		const run = f.stage(1, true, true);
		try {
			await waiting.promise;
			expect(f.runtime().stop(f.key)).toBe(true);
			expect(stopped).toBe(true);
		} finally {
			end.resolve();
			await run;
		}
		expect(await f.service().list(sam)).toEqual([]);
		expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
	});
	test("a native prompt never comes back after a restart or gains a new deadline", async () => {
		const f = await fixture();
		const deadline = Date.now() + 800;
		f.state.grace = async ({ occurrence }) => ({
			prompt: `native:${occurrence}`,
			expiresAt: deadline,
			published: () => {},
			close: () => {},
		});
		const [a, b] = await f.issue(2, true);
		expect(a?.expiresAt).toBe(deadline);
		f.restart();
		expect(await f.service().list(sam)).toEqual([]);
		expect(await f.service().decide(sam, press(required(a)))).toBeUndefined();
		await Bun.sleep(Math.max(0, deadline - Date.now() + 10));
		expect((await f.service().read(sam, required(b).ref))?.phase).toBe(
			"expired",
		);
		expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
		expect(f.effects).toHaveLength(0);
	});
	test("listing retires earlier views if the login is revoked while a sibling is read", async () => {
		const f = await fixture();
		await f.issue(2);
		let reads = 0;
		f.state.check = async (event) => {
			if (event.kind === "read" && ++reads === 2) f.state.allowed = false;
		};
		expect(await f.service().list(sam)).toEqual([]);
		f.state.allowed = true;
		expect(await f.service().list(sam)).toHaveLength(2);
	});
	test("a reissued call still observes live withdrawal while running", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		const api = f.service();
		await api.stop(sam, stop(card));
		const fresh = required(await api.reissue(sam, card));
		const started = Promise.withResolvers<void>();
		const end = Promise.withResolvers<void>();
		f.state.effect = async () => {
			started.resolve();
			await end.promise;
		};
		await api.decide(sam, press(fresh));
		try {
			await started.promise;
			await api.stop(sam, stop(card));
			expect(f.effects[0]?.turn.signal?.aborted).toBe(false);
			f.state.withdraw.abort();
			expect(f.effects[0]?.turn.signal?.aborted).toBe(true);
		} finally {
			end.resolve();
			await f.drain();
		}
		expect((await api.read(sam, fresh.ref))?.phase).toBe("stopped");
	});
	test("a concurrent decline and approval report one winner and invoke only its callback", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		const choices = await Promise.all([
			f.service().decide(sam, press(card, "approve")),
			f.service().decide(sam, press(card, "decline")),
		]);
		await f.drain();
		const winner = required(choices[0]?.decision).choice;
		expect(choices[1]?.decision?.choice).toBe(winner);
		expect(f.effects).toHaveLength(winner === "approve" ? 1 : 0);
		expect(f.state.declines).toBe(winner === "decline" ? 1 : 0);
	});
	test("discard and failed publication expose nothing, a failed decision or claim commit spends no effect", async () => {
		const f = await fixture();
		const origin = await f.stage();
		origin.discard();
		expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
		const pending = await f.stage();
		let fail = "publish";
		let dispatchChecks = 0;
		f.state.check = async (event, tx) => {
			if (event.kind !== fail || (fail === "dispatch" && ++dispatchChecks < 2))
				return;
			// PostgreSQL must reject COMMIT itself, after the operation mutation succeeded.
			await tx`CREATE TEMP TABLE proof (id int primary key) ON COMMIT DROP`;
			await tx`CREATE TEMP TABLE unproven (id int REFERENCES proof(id) DEFERRABLE INITIALLY DEFERRED) ON COMMIT DROP`;
			await tx`INSERT INTO unproven VALUES (1)`;
		};
		await expect(pending.commit()).rejects.toThrow();
		expect(await f.service().list(sam)).toEqual([]);
		fail = "";
		const card = required((await f.issue())[0]);
		const api = f.service();
		fail = "decide";
		await expect(api.decide(sam, press(card, "decline"))).rejects.toThrow();
		expect(f.state.declines).toBe(0);
		expect((await api.read(sam, card.ref))?.phase).toBe("open");
		fail = "dispatch";
		const request = press(card);
		expect((await api.decide(sam, request))?.decision?.choice).toBe("approve");
		await f.drain();
		expect(dispatchChecks).toBe(2);
		expect((await api.read(sam, card.ref))?.phase).toBe("stale");
		fail = "";
		f.restart();
		await f.service().decide(sam, request);
		await f.drain();
		expect(f.effects).toHaveLength(0);
	});
	test("Stop during grace and in queue targets only A; reissue retains the deadline but no authority", async () => {
		const f = await fixture();
		const published: string[] = [];
		f.state.grace = async () => ({
			prompt: "native:one",
			expiresAt: Date.now() + 60_000,
			published: (card) => published.push(card.ref),
			close: () => {},
		});
		const a = required((await f.issue(1, true))[0]);
		const api = f.service();
		expect(published).toEqual([a.ref]);
		expect(a.prompt).toBe("native:one");
		f.state.canStop = false;
		expect(await api.stop(sam, stop(a))).toBeUndefined();
		expect((await api.read(sam, a.ref))?.target).toBeUndefined();
		f.state.canStop = true;
		expect((await api.stop(sam, stop(a)))?.phase).toBe("cancelled");
		await api.decide(sam, press(a));
		expect(f.state.declines).toBe(0);
		const b = required((await f.issue())[0]);
		const release = Promise.withResolvers<void>();
		const busy = f.queue.run(f.key, () => release.promise);
		const request = press(b);
		try {
			expect((await api.decide(sam, request))?.phase).toBe("queued");
			expect(
				await api.stop(sam, { ...stop(b), target: required(a.target) }),
			).toBeUndefined();
			expect((await api.stop(sam, stop(b)))?.phase).toBe("stopped");
		} finally {
			release.resolve();
			await busy;
		}
		await f.drain();
		const fresh = required(await api.reissue(sam, b));
		expect(fresh.ref).not.toBe(b.ref);
		expect(fresh.generation).not.toBe(b.generation);
		expect(fresh.target).not.toBe(b.target);
		expect(fresh.expiresAt).toBe(b.expiresAt);
		await api.decide(sam, request);
		await api.stop(sam, stop(b));
		expect(f.effects).toHaveLength(0);
		await api.decide(sam, press(fresh));
		await f.drain();
		expect(f.effects).toHaveLength(1);
	});
	test("a late native answer uses the bound prompt and the exact running signal, never another turn", async () => {
		const f = await fixture();
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		f.state.effect = async () => {
			started.resolve();
			await release.promise;
		};
		f.state.grace = async () => ({
			prompt: "native:two",
			expiresAt: Date.now() + 60_000,
			published: () => {},
			close: () => {},
		});
		const card = required((await f.issue(1, true))[0]);
		const api = f.service();
		await api.decide(sam, press(card));
		try {
			await started.promise;
			expect(f.effects[0]?.turn.approvedPrompt).toBe("native:two");
			expect((await api.stop(sam, stop(card)))?.phase).toBe("stopping");
			expect(f.effects[0]?.turn.signal?.aborted).toBe(true);
		} finally {
			release.resolve();
			await f.drain();
		}
		expect((await api.read(sam, card.ref))?.phase).toBe("stopped");
		expect(await api.reissue(sam, card)).toBeUndefined();
	});
	test("only provable durable calls rebind after restart, rerunning neither a model nor a receipt", async () => {
		const f = await fixture();
		const [a, b] = await f.issue(2);
		const request = press(required(a));
		const counts = [f.state.models, f.state.judgments];
		f.restart();
		expect(await f.runtime().hasHeldActions(f.key)).toBe(true);
		expect(await f.service().list(sam)).toHaveLength(2);
		await f.service().decide(sam, request);
		await f.drain();
		f.restart();
		await f.service().decide(sam, request);
		await f.service().decide(sam, press(required(b), "decline"));
		await f.drain();
		expect(f.effects).toHaveLength(1);
		expect(f.state.declines).toBe(1);
		expect([f.state.models, f.state.judgments]).toEqual(counts);
		f.state.rebind = false;
		const c = required((await f.issue())[0]);
		f.restart();
		expect(await f.service().decide(sam, press(c))).toBeUndefined();
		await f.drain();
		expect(f.effects).toHaveLength(1);
	});
	test("fresh actor, requester, names, target, policy and supersession guard both choices, even decline", async () => {
		const f = await fixture();
		const api = f.service();
		const card = required((await f.issue())[0]);
		expect(await api.list(ada)).toEqual([]);
		expect(await api.read({ ...sam }, card.ref)).toBeUndefined();
		for (const invalidate of [
			{ allowed: false },
			{ canDecide: false },
			{ requester: "ada" },
			{ generation: "seat:5" },
			{ target: "box:b" },
			{ provider: "other" },
			{ policy: "rules:2" },
			{ named: async () => [] },
			{
				named: async () => {
					throw new Error("unavailable");
				},
			},
			{ speakerOnly: false },
		]) {
			const before = { ...f.state };
			Object.assign(f.state, invalidate);
			for (const choice of ["approve", "decline"] as const)
				expect(await api.decide(sam, press(card, choice))).toBeUndefined();
			expect(f.state.declines).toBe(0);
			Object.assign(f.state, before);
		}
		f.state.withdraw.abort();
		await api.decide(sam, press(card, "decline"));
		expect(await api.list(sam)).toEqual([]);
		expect(f.effects).toHaveLength(0);
		expect(f.state.declines).toBe(0);
	});
	test("loss of named approval during the final source transaction prevents execution", async () => {
		const f = await fixture();
		const card = required((await f.issue())[0]);
		f.state.check = async (event) => {
			if (event.kind === "effect") f.state.named = async () => [];
		};
		expect((await f.service().decide(sam, press(card)))?.decision?.choice).toBe(
			"approve",
		);
		await f.drain();
		expect(f.effects).toHaveLength(0);
	});
	test("last hook and live check fence dispatch after approval; speech and reset never inherit authority", async () => {
		const f = await fixture();
		const [a, b] = await f.issue(2);
		f.state.before = async () => {
			f.state.allowed = false;
		};
		await f.service().decide(sam, press(required(a)));
		await f.drain();
		expect(f.effects).toHaveLength(0);
		f.state.allowed = true;
		await f.runtime().startFresh(f.key);
		await f.service().decide(sam, press(required(b)));
		await f.drain();
		expect(f.effects).toHaveLength(0);
		expect(await f.runtime().hasHeldActions(f.key)).toBe(false);
	});
});
