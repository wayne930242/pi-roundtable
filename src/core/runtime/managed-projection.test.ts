import { expect, test } from "bun:test";
import { registerSessionResourceCleanup } from "@earendil-works/pi-ai";
import { describeDb } from "../testing/database.ts";
import {
	commitReplies,
	managedFixture,
	press,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";

const barrier = () => Promise.withResolvers<void>();

describeDb("proof for the projected occurrence", () => {
	const fixture = managedFixture();
	test("an origin releases its requester watch on reset, or keeps it through the last handoff deadline", async () => {
		const f = await fixture();
		const producer = f.service().register({ ...f.source, name: "watched" });
		const notices: (number | undefined)[] = [];
		const stage = () =>
			f.stage(1, false, false, {
				begin: (locator) =>
					producer.begin({
						...locator,
						settled: (until) => notices.push(until),
					}),
			});
		const pending = await stage();
		await f.runtime().startFresh(f.key);
		expect(notices).toHaveLength(1);
		expect(notices[0]).toBeUndefined();
		pending.discard();
		const live = await stage();
		await live.commit();
		live.discard();
		const card = required((await f.service().list(sam))[0]);
		expect(notices).toHaveLength(2);
		expect(notices[1]).toBe(card.expiresAt);
	});
	for (const revoke of ["stop", "decision"])
		test(`a source lock wait requires new ${revoke} proof on the winning decision`, async () => {
			const f = await fixture();
			const card = required((await f.issue())[0]);
			const api = f.service(),
				approval = press(card),
				competing = press(card, "decline");
			const release = barrier(),
				locked = barrier(),
				resume = barrier(),
				reading = barrier(),
				deciding = barrier();
			const occupied = f.queue.run(f.key, () => release.promise);
			f.state.check = async (e, tx) => {
				if (e.kind === "read") reading.resolve();
				if (e.requestId === competing.requestId) deciding.resolve();
				await tx`SELECT pg_advisory_xact_lock(113359)`;
				if (e.requestId === approval.requestId && e.kind === "decide") {
					locked.resolve();
					await resume.promise;
				}
				if (revoke === "stop") f.state.canStop = !e.decisionRequestId;
				else if (e.kind === "read" || e.requestId === competing.requestId)
					f.state.canDecide = !e.decisionRequestId;
			};
			try {
				const first = api.decide(sam, approval);
				await locked.promise;
				const view = api.read(sam, card.ref),
					duplicate = api.decide(sam, competing);
				await Promise.all([reading.promise, deciding.promise]);
				resume.resolve();
				const [winner, detail, second] = await Promise.all([
					first,
					view,
					duplicate,
				]);
				const later = await api.read(sam, card.ref);
				const again = await api.decide(sam, competing);
				if (revoke === "stop") {
					for (const item of [winner, detail, second, later, again]) {
						expect(item?.phase).toBe("queued");
						expect(item?.target).toBeUndefined();
					}
					expect(await api.control(sam, card)).toBeUndefined();
					expect(await api.stop(sam, stop(card))).toBeUndefined();
				} else
					expect([detail, second, later, again]).toEqual([
						undefined,
						undefined,
						undefined,
						undefined,
					]);
			} finally {
				resume.resolve();
				release.resolve();
				await occupied;
				await f.drain();
			}
		});
	test("reissue never transfers Stop proof for the predecessor", async () => {
		const f = await fixture(),
			api = f.service();
		const card = required((await f.issue())[0]);
		await api.stop(sam, stop(card));
		f.state.check = async (e) => {
			f.state.canStop = e.key?.ref === card.ref;
		};
		const fresh = required(await api.reissue(sam, card));
		expect(fresh.target).toBeUndefined();
		expect(await api.control(sam, fresh)).toBeUndefined();
		expect((await api.read(sam, fresh.ref))?.target).toBeUndefined();
	});
	test("reissue rechecks the winning request if the predecessor changes while waiting on the source", async () => {
		const f = await fixture(),
			api = f.service();
		const card = required((await f.issue())[0]);
		const release = barrier(),
			ready = barrier(),
			resume = barrier();
		const occupied = f.queue.run(f.key, () => release.promise);
		f.state.check = async (event) => {
			if (event.kind !== "reissue") return;
			ready.resolve();
			await resume.promise;
			f.state.canDecide = !event.decisionRequestId;
		};
		const successor = api.reissue(sam, card);
		try {
			await ready.promise;
			expect((await api.decide(sam, press(card)))?.phase).toBe("queued");
			expect((await api.stop(sam, stop(card)))?.phase).toBe("stopped");
			resume.resolve();
			expect(await successor).toBeUndefined();
			expect(
				await f.sql`SELECT ref FROM approval_operations WHERE predecessor=${card.ref}`,
			).toHaveLength(0);
		} finally {
			resume.resolve();
			release.resolve();
			await successor;
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
	});
	test("a peer cannot offer an open target after its delayed commit response", async () => {
		const f = await fixture(),
			api = f.service(),
			peer = f.peer().service;
		const card = required((await f.issue())[0]);
		const release = barrier(),
			committed = barrier(),
			resume = barrier();
		const occupied = f.queue.run(f.key, () => release.promise);
		using hook = commitReplies(f.sql);
		let count = 0;
		f.state.check = async (e, tx) => {
			if (e.kind === "read" || e.kind === "control")
				hook.replies.set(tx, async () => {
					if (++count === 2) committed.resolve();
					await resume.promise;
				});
		};
		try {
			const view = peer.read(sam, card.ref),
				control = peer.control(sam, card);
			await committed.promise;
			expect((await api.decide(sam, press(card)))?.phase).toBe("queued");
			resume.resolve();
			expect([(await view)?.target, (await control)?.target]).toEqual([
				undefined,
				undefined,
			]);
		} finally {
			resume.resolve();
			release.resolve();
			await occupied;
			await f.drain();
		}
	});
	test("revoked live audience hides details and retries, not the independent Stop route", async () => {
		const f = await fixture(),
			api = f.service(),
			peer = f.peer().service;
		const card = required((await f.issue())[0]),
			request = press(card);
		const release = barrier(),
			occupied = f.queue.run(f.key, () => release.promise);
		try {
			await api.decide(sam, request);
			f.state.named = async () => [];
			expect((await api.control(sam, card))?.target).toBe(card.target);
			const views = await Promise.all([
				api.read(sam, card.ref),
				peer.read(sam, card.ref),
				api.decide(sam, request),
			]);
			expect(views).toEqual([undefined, undefined, undefined]);
		} finally {
			release.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
		expect(await api.read(sam, card.ref)).toBeUndefined();
		f.state.named = async () => [sam.principalId];
		expect((await api.read(sam, card.ref))?.phase).toBe("stale");
	});
	for (const action of [
		"open read",
		"receipt read",
		"approval",
		"retry",
		"reissue",
	])
		test(`a delayed ${action} response loses its audience before delivery`, async () => {
			const f = await fixture(),
				api = f.service();
			const card = required((await f.issue())[0]),
				request = press(card);
			const release = barrier(),
				occupied = f.queue.run(f.key, () => release.promise);
			using hook = commitReplies(f.sql);
			try {
				if (action === "receipt read" || action === "retry")
					await api.decide(sam, request);
				if (action === "reissue") await api.stop(sam, stop(card));
				let revoked = false;
				f.state.check = async (_, tx) => {
					hook.replies.set(tx, async () => {
						revoked = true;
						f.state.named = async () => [];
					});
				};
				const response = action.endsWith("read")
					? await api.read(sam, card.ref)
					: action === "reissue"
						? await api.reissue(sam, card)
						: await api.decide(sam, request);
				expect(revoked).toBe(true);
				expect(response).toBeUndefined();
			} finally {
				release.resolve();
				await occupied;
				await f.drain();
			}
			expect(f.effects).toHaveLength(0);
		});
	test("a malformed Stop cannot trigger an unavailable notice", async () => {
		const f = await fixture(),
			peer = f.peer().service;
		const card = required((await f.issue())[0]);
		const release = barrier(),
			occupied = f.queue.run(f.key, () => release.promise);
		let notices = 0;
		try {
			await f.service().decide(sam, press(card));
			for (const requestId of [
				undefined,
				"",
				"not-a-uuid",
				crypto.randomUUID(),
			]) {
				const request = Object.assign(stop(card), { requestId });
				expect(
					await peer.stop(sam, request, () => {
						notices++;
					}),
				).toBeUndefined();
			}
			expect(notices).toBe(1);
		} finally {
			release.resolve();
			await occupied;
			await f.drain();
		}
	});
	for (const observation of ["read", "list", "retry"])
		test(`the first committed ${observation} closes a cancelled native prompt exactly once`, async () => {
			const f = await fixture(),
				api = f.service();
			let closed = 0;
			f.state.grace = async () => ({
				prompt: "native:p",
				expiresAt: Date.now() + 60000,
				published() {},
				close() {
					closed++;
				},
			});
			const card = required((await f.issue(1, true))[0]),
				command = stop(card);
			if (observation === "retry") {
				using hook = commitReplies(f.sql);
				f.state.check = async (e, tx) => {
					if (e.kind === "stop")
						hook.replies.set(tx, async () => {
							throw new Error("lost reply");
						});
				};
				await expect(api.stop(sam, command)).rejects.toThrow("lost reply");
				f.state.check = async () => {};
				expect((await api.stop(sam, command))?.phase).toBe("cancelled");
			} else {
				expect((await f.peer().service.stop(sam, command))?.phase).toBe(
					"cancelled",
				);
				if (observation === "read")
					expect((await api.read(sam, card.ref))?.phase).toBe("cancelled");
				else expect(await api.list(sam)).toEqual([]);
			}
			expect(closed).toBe(1);
			await api.stop(sam, command);
			await api.read(sam, card.ref);
			expect(closed).toBe(1);
			expect(f.state.declines).toBe(0);
		});
	test("a read which first located an open prompt closes a peer cancellation seen under lock", async () => {
		const f = await fixture(),
			api = f.service(),
			peer = f.peer().service;
		let closed = 0;
		f.state.grace = async () => ({
			prompt: "native:race",
			expiresAt: Date.now() + 60000,
			published() {},
			close() {
				closed++;
			},
		});
		const card = required((await f.issue(1, true))[0]);
		const ready = barrier(),
			resume = barrier();
		f.state.check = async (e) => {
			if (e.kind === "read") {
				ready.resolve();
				await resume.promise;
			}
		};
		const reading = api.read(sam, card.ref);
		try {
			await ready.promise;
			expect((await peer.stop(sam, stop(card)))?.phase).toBe("cancelled");
		} finally {
			resume.resolve();
		}
		expect((await reading)?.phase).toBe("cancelled");
		expect(closed).toBe(1);
	});
	test("closing an observed terminal prompt cannot eat the confirmed decline callback", async () => {
		const f = await fixture(),
			api = f.service();
		let closed = 0;
		const events: string[] = [];
		f.state.grace = async () => ({
			prompt: "native:decline",
			expiresAt: Date.now() + 60000,
			published() {},
			decided(choice) {
				events.push(choice);
			},
			close() {
				events.push("closed");
				closed++;
			},
		});
		const card = required((await f.issue(1, true))[0]);
		const ready = barrier(),
			resume = barrier();
		using hook = commitReplies(f.sql);
		f.state.check = async (e, tx) => {
			if (e.kind === "decide")
				hook.replies.set(tx, async () => {
					ready.resolve();
					await resume.promise;
				});
		};
		const decision = api.decide(sam, press(card, "decline"));
		try {
			await ready.promise;
			expect((await api.read(sam, card.ref))?.phase).toBe("declined");
			expect([closed, f.state.declines]).toEqual([1, 0]);
		} finally {
			resume.resolve();
			await decision;
		}
		expect([closed, f.state.declines]).toEqual([1, 1]);
		expect(events).toEqual(["decline", "closed"]);
	});
	test("disposing an executor retires queued jobs without waiting for unrelated work", async () => {
		const f = await fixture(),
			card = required((await f.issue())[0]),
			request = press(card);
		const release = barrier(),
			occupied = f.queue.run(f.key, () => release.promise);
		try {
			await f.service().decide(sam, request);
			f.restart();
			const api = f.service(),
				view = await api.read(sam, card.ref),
				receipt = await api.decide(sam, request);
			const held = await f.runtime().hasHeldActions(f.key);
			const pins =
				await f.sql`SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`;
			expect([view?.phase, receipt?.phase, held, pins.length]).toEqual([
				"stale",
				"stale",
				false,
				0,
			]);
		} finally {
			release.resolve();
			await occupied;
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
	});
});

describeDb("task inspection lifetime", () => {
	const create = managedFixture(2, true);
	for (const action of ["turn", "effect"])
		test(`reading a sibling cannot dispose the live task ${action}`, async () => {
			const f = await create(true, true),
				api = f.service();
			const [a, b] = await f.issue(2);
			const [row] =
				await f.sql`SELECT binding::jsonb->'payload'->>'sessionId' AS id FROM approval_operations WHERE ref=${required(a).ref}`;
			const entered = barrier(),
				release = barrier();
			const pause = async () => {
				entered.resolve();
				await release.promise;
			};
			f.state.enqueue = async (call, _id, _signal, run) => {
				await f.queue.run(call.session, run);
			};
			let cleanups = 0;
			const unregister = registerSessionResourceCleanup((id) => {
				if (id === row.id) cleanups++;
			});
			let active: Promise<unknown> | undefined;
			try {
				if (action === "turn") {
					f.state.before = pause;
					active = f.queue.run(f.key, () => f.say(false));
				} else {
					f.state.effect = pause;
					await api.decide(sam, press(required(a)));
					active = f.drain();
				}
				await entered.promise;
				cleanups = 0;
				expect((await api.read(sam, required(b).ref))?.phase).toBe("open");
				expect(cleanups).toBe(0);
			} finally {
				release.resolve();
				await active;
				unregister();
			}
			expect(cleanups).toBe(1);
		});
});
