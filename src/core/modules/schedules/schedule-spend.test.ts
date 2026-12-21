import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { BackgroundTurn, ChannelClaim } from "../../contract/channels.ts";
import type {
	SurfaceApprovalInput,
	TurnApproval,
} from "../../contract/surface.ts";
import { silentLogger } from "../../kernel/log.ts";
import { ChannelQueue } from "../../routing/channel-queue.ts";
import { ChannelRouter } from "../../routing/channel-router.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import { describeDb } from "../../testing/database.ts";
import {
	managedFixture,
	press,
	requester,
	required,
	sam,
	stop,
} from "../../testing/managed-fixture.ts";
import { fakePrechecks } from "../../testing/prechecks.ts";
import { ConversationBackgroundTurns } from "../background/background-turns.ts";
import { PgScheduleStore } from "./schedule-store.ts";
import { Scheduler } from "./scheduler.ts";

// Exercise the runtime's own publication, admission and restart path rather than calling
// the scheduler's verifier directly. Only the surface and the model are synthetic.
describeDb("managed effects from an actual scheduled turn", () => {
	const fixture = managedFixture();
	async function fire(once = true, direct = false) {
		const f = await fixture();
		for (const migration of PgScheduleStore.migrations())
			await migration.up(f.sql);
		const store = await PgScheduleStore.attach(f.sql);
		const now = new Date("2025-05-01T08:00:00Z");
		const row = await store.create({
			channel: f.key,
			target: "owner",
			title: "single",
			prompt: "deliver",
			createdById: requester.id,
			createdByName: requester.name,
			createdTier: requester.tier,
			nextRun: now,
			recurrence: once
				? { kind: "once", date: "2025-05-01", time: "08:00" }
				: {
						kind: "every",
						startDate: "2025-05-01",
						time: "08:00",
						everyDays: 1,
					},
			precheck: "check",
		});
		const logger = silentLogger();
		const state = { work: 0, turns: 0, origins: 0 };
		let clock = now;
		const trace = { begins: 0, lateValidation: 0, plain: 0, refused: false };
		const checks = new Set<string>();
		f.state.check = async ({ kind }) => {
			checks.add(kind);
		};
		let accepts = (_turn: BackgroundTurn) => !direct;
		const claim: ChannelClaim = {
			name: "desk",
			priority: 1,
			owns: (key) => key === f.key,
			admit: () => undefined,
			startFresh: async () => "desk",
			backgroundRefusal: (turn) =>
				!trace.refused && accepts(turn) ? undefined : "unrecognized firing",
			background: async () => {
				trace.plain++;
				throw new Error("unbound retry");
			},
			backgroundWithApproval: async (turn) => {
				state.turns++;
				const { proof, occasion, producer } = turn.approval;
				const origin = producer.begin({ proof, occasion, turnId: turn.turnId });
				const name = "deliver_bundle";
				f.core.setResponses([
					fauxAssistantMessage(
						[1, 2].map(() => fauxToolCall(name, { items: '["a","b"]' })),
						{ stopReason: "toolUse" },
					),
					fauxAssistantMessage("Held."),
				]);
				const result = await f.runtime().runTurn({
					channel: f.key,
					selection: { id: "deliver", tools: [name], groups: ["extra"] },
					speaker: required(turn.speaker),
					text: turn.text,
					approvalOrigin: origin,
				});
				if (!result.ok) {
					origin.discard();
					throw new Error("scheduled runtime refused");
				}
				await origin.commit();
				return { status: "ran" };
			},
		};
		const principals = { speakerFor: async () => requester };
		const conversations = new ChannelRouter({
			claims: [claim],
			queue: new ChannelQueue(),
			principals,
			logger,
			targets: () => PERSONAL_TARGET,
		});
		const principalOf = async () => requester.principalId;
		const runner = new ConversationBackgroundTurns({
			conversations,
			principalOf,
			logger,
			system: { id: "host", name: "Host" },
		});
		const prechecks = fakePrechecks({
			name: "check",
			description: "synthetic",
			run: () => {
				state.work++;
				return { wake: true, context: "ok" };
			},
		});
		const start = () => {
			const api = f.service();
			const producer = api.register({ ...f.source, name: `schedule:${f.key}` });
			const surfaces = {
				approvals: (input: SurfaceApprovalInput): TurnApproval => {
					state.origins++;
					const proof = "request:1";
					if (!direct) return { producer, proof };
					if (input.kind !== "schedule") throw new Error("not scheduled");
					const registered: TurnApproval["producer"] = Object.freeze({
						begin(locator: Parameters<typeof producer.begin>[0]) {
							if (++trace.begins !== 1) throw new Error("second begin");
							return producer.begin(locator);
						},
					});
					const validateSchedule = async () => {
						if (trace.begins) trace.lateValidation++;
						return !trace.begins;
					};
					accepts = ({ channel, speaker, turnId, approval }) =>
						channel === input.channel &&
						speaker?.id === input.speaker.id &&
						speaker.principalId === input.speaker.principalId &&
						speaker.tier === input.speaker.tier &&
						turnId === input.turnId &&
						approval?.occasion.proof === input.occasion.proof &&
						approval.proof === proof &&
						approval.originalReply === true &&
						approval.producer === registered &&
						approval.validateSchedule === validateSchedule;
					return {
						producer: registered,
						proof,
						originalReply: true,
						validateSchedule,
					};
				},
			};
			return new Scheduler({
				store,
				runner,
				prechecks,
				logger,
				now: () => clock,
				approvals: {
					store,
					conversations,
					principals,
					principalOf,
					api,
					surfaces,
				},
			});
		};
		const tick = async (scheduler: Scheduler) => {
			await scheduler.tick();
			await scheduler.idle();
		};
		const scheduler = start();
		await tick(scheduler);
		const cards = await f.service().list(sam);
		expect(cards).toHaveLength(2);
		return {
			f,
			store,
			row,
			state,
			trace,
			checks,
			scheduler,
			first: required(cards[0]),
			second: required(cards[1]),
			restart: async (afterDays = 0) => {
				clock = new Date(+clock + afterDays * 86_400_000);
				f.restart();
				await tick(start());
			},
		};
	}
	for (const once of [true, false])
		test(`original reply, once=${once}: two holds, one Stop, one effect, no second origin`, async () => {
			const { f, row, store, first, second, state, trace, checks, scheduler } =
				await fire(once, true);
			try {
				const api = f.service();
				expect(!!(await store.get(row.id))).toBe(!once);
				expect(f.effects).toHaveLength(0);
				expect((await api.read(sam, first.ref))?.phase).toBe("open");
				trace.refused = true;
				expect(await api.list(sam)).toEqual([]);
				expect(await api.decide(sam, press(second))).toBeUndefined();
				expect((await api.stop(sam, stop(first)))?.phase).toBe("cancelled");
				trace.refused = false;
				f.state.canDecide = false;
				expect(await api.decide(sam, press(second))).toBeUndefined();
				f.state.canDecide = true;
				const request = press(second);
				await api.decide(sam, request);
				await f.drain();
				await api.decide(sam, request);
				await api.decide(sam, press(first));
				await f.drain();
				expect((await api.read(sam, second.ref))?.phase).toBe("succeeded");
				expect(f.effects).toHaveLength(1);
				for (const kind of ["publish", "read", "decide", "dispatch", "effect"])
					expect(checks.has(kind)).toBe(true);
				expect(trace).toEqual({
					begins: 1,
					plain: 0,
					lateValidation: 0,
					refused: false,
				});
				expect(state).toEqual({ work: 1, turns: 1, origins: 1 });
				expect(f.state.models).toBe(2);
			} finally {
				await scheduler.stop();
				if (!once) await store.remove(row.id);
			}
		});
	test("a consumed one-shot survives restart only as its two original calls; Stop one, release the other once", async () => {
		const { f, store, row, state, first, second, restart } = await fire();
		expect(await store.get(row.id)).toBeUndefined();
		await restart();
		expect(f.effects).toHaveLength(0);
		const api = f.service();
		expect(await api.stop(sam, stop(first))).toBeDefined();
		await api.decide(sam, press(first));
		f.state.canDecide = false;
		await api.decide(sam, press(second));
		await f.drain();
		expect(f.effects).toHaveLength(0);
		f.state.canDecide = true;
		const request = press(second);
		await api.decide(sam, request);
		await f.drain();
		await api.decide(sam, request);
		await f.drain();
		expect(f.effects).toHaveLength(1);
		expect(state).toEqual({ work: 1, turns: 1, origins: 1 });
		expect(f.state.models).toBe(2);
	});
	test("retention cannot take away a pending sibling or either historical receipt", async () => {
		const { f, first, second, restart } = await fire();
		const declined = await f.service().decide(sam, press(first, "decline"));
		expect(declined?.phase).toBe("declined");
		await restart(90);
		expect((await f.service().read(sam, first.ref))?.decision).toEqual(
			declined?.decision,
		);
		expect((await f.service().read(sam, second.ref))?.phase).toBe("open");
		const stopped = await f.service().stop(sam, stop(second));
		expect(stopped?.phase).toBe("cancelled");
		await restart(90);
		expect((await f.service().read(sam, first.ref))?.phase).toBe("declined");
		expect((await f.service().read(sam, second.ref))?.stoppedAt).toBe(
			stopped?.stoppedAt,
		);
		expect(f.effects).toHaveLength(0);
	});
	test("a queued effect cannot use a deleted definition, and its other call can still be stopped", async () => {
		const { f, store, row, state, first, second } = await fire(false);
		const hold = Promise.withResolvers<void>();
		const queued = f.queue.run(f.key, () => hold.promise);
		try {
			await f.service().decide(sam, press(first));
			await store.remove(row.id);
			expect(await f.service().stop(sam, stop(second))).toBeDefined();
		} finally {
			hold.resolve();
			await queued;
		}
		await f.drain();
		expect(f.effects).toHaveLength(0);
		expect(state).toEqual({ work: 1, turns: 1, origins: 1 });
	});
});
