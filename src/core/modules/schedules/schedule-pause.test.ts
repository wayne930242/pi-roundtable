import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { silentLogger } from "../../kernel/log.ts";
import type { ScheduleStore } from "../../plugin-api/services.ts";
import { runsAsCreator } from "../../testing/background.ts";
import {
	describeDb,
	openTestStore,
	type TestStore,
} from "../../testing/database.ts";
import { nextRun, parseRecurrence } from "./recurrence.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import {
	PgScheduleStore,
	type ScheduleChange,
	scheduleDatabase,
} from "./schedule-store.ts";
import {
	callScheduleTool,
	type ScheduleToolContext,
} from "./schedule-tools.ts";
import { Scheduler } from "./scheduler.ts";

describeDb("pause schedules", () => {
	let store: TestStore<PgScheduleStore>;
	beforeAll(async () => {
		store = await openTestStore(PgScheduleStore);
	});
	beforeEach(async () => {
		await scheduleDatabase(store)`TRUNCATE schedules`;
	});
	afterAll(async () => {
		await store.close();
	});
	const channel = "web:pause";
	const author = {
		principalId: "a",
		id: "a",
		name: "A",
		tier: "owner",
	} as const;
	const old = new Date("2020-01-01T00:00Z");
	const daily = parseRecurrence({ time: "12:00" }, old);
	const base = {
		channel,
		target: "open",
		title: "Check",
		prompt: "Read",
		createdById: "a",
		createdByName: "A",
		createdTier: "owner",
		recurrence: daily,
		nextRun: old,
	} as const;
	const ctx = (): ScheduleToolContext => ({
		store,
		channel,
		author,
		now: new Date(),
		target: {
			name: "open",
			label: () => "Open",
			schedules: { perChannel: 5, promptChars: 2000, aheadDays: 90 },
		},
	});
	const toggle = (id: number, paused: boolean) =>
		callScheduleTool(ctx(), "schedule_update", { id, paused });
	test("pause wins over a stale claim, keeps approvals, history and the linked summary; resume skips missed days", async () => {
		const saved = await store.create({
			...base,
			precheckScript: "export default () => false",
			precheckTools: [
				{ server: "test", tool: "read", held: "approve", scope: ["exact"] },
			],
		});
		const { id } = saved;
		await store.claim(saved, new Date(old.getTime() + 86400000), old);
		await store.recordStatus(id, "ran");
		const [due] = await store.due(new Date());
		if (!due) throw Error("missing due");
		const [link] = await store.summaries();
		if (!link) throw Error("missing linked summary");
		expect(await toggle(id, true)).toContain("paused");
		expect(await store.due(new Date())).toEqual([]);
		expect(await store.claim(due, undefined, new Date())).toBe(false);
		const paused = await store.get(id);
		expect(paused).toEqual({ ...due, paused: true });
		if (!paused) throw Error("deleted");
		expect(revisionOf(paused)).toBe(revisionOf(due));
		expect(await store.claim(paused, undefined, new Date())).toBe(false);
		expect(await store.summaries()).toEqual([{ ...link, paused: true }]);
		expect(
			await callScheduleTool(ctx(), "schedule_list", { id }),
		).not.toContain(", next ");
		const now = new Date();
		await toggle(id, false);
		const resumed = await store.get(id);
		expect(resumed).toMatchObject({ ...due, nextRun: nextRun(daily, now) });
		expect(resumed && revisionOf(resumed)).toBe(revisionOf(due));
		expect(await store.due(now)).toEqual([]);
	});
	test("a running firing finishes but the next tick cannot claim another", async () => {
		const now = new Date();
		const { id } = await store.create({ ...base, nextRun: now });
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		let count = 0;
		const scheduler = new Scheduler({
			store,
			logger: silentLogger(),
			now: () => now,
			runner: {
				runsAs: runsAsCreator,
				runScheduled: async () => {
					count++;
					started.resolve();
					await finish.promise;
					return { status: "ran" };
				},
			},
		});
		try {
			await scheduler.tick();
			await started.promise;
			await toggle(id, true);
			now.setUTCDate(now.getUTCDate() + 1);
			await scheduler.tick();
		} finally {
			finish.resolve();
			await scheduler.idle();
			await scheduler.stop();
		}
		expect(count).toBe(1);
		expect(await store.get(id)).toMatchObject({
			paused: true,
			lastStatus: "ran",
		});
	});
	test("past once stays paused until retimed; editing does not resume it", async () => {
		const { id } = await store.create({
			...base,
			recurrence: parseRecurrence({ in_minutes: 1 }, old),
			nextRun: new Date(old.getTime() + 60000),
		});
		await toggle(id, true);
		await expect(toggle(id, false)).rejects.toThrow(/passed/);
		expect(await store.due(new Date())).toEqual([]);
		await callScheduleTool(ctx(), "schedule_update", { id, in_minutes: 60 });
		const edited = await store.get(id);
		expect(edited?.paused).toBe(true);
		await toggle(id, false);
		expect((await store.get(id))?.nextRun).toEqual(edited?.nextRun);
		expect(await store.due(new Date("2100-01-01"))).toHaveLength(1);
	});
	test("a store that knows no pause is not reported as having paused", async () => {
		const { id } = await store.create(base);
		// A host's own store from before schedules could be paused: it passes the word over.
		const older = {
			get: (number: number) => store.get(number),
			forChannel: (key: typeof channel) => store.forChannel(key),
			update: (
				key: typeof channel,
				number: number,
				{ paused, ...change }: ScheduleChange,
			) => store.update(key, number, change),
		} as unknown as ScheduleStore;
		const change = (input: object) =>
			callScheduleTool({ ...ctx(), store: older }, "schedule_update", {
				id,
				...input,
			});
		await expect(change({ paused: true })).rejects.toThrow(
			/does not pause schedules.*still runs/,
		);
		expect(await change({ title: "Renamed" })).toContain("next run");
		expect(await change({ paused: false })).toContain("next run");
	});
	test("a lower tier cannot pause an owner's schedule", async () => {
		const { id } = await store.create(base);
		await expect(
			callScheduleTool(
				{ ...ctx(), author: { ...author, tier: "member" } },
				"schedule_update",
				{ id, paused: true },
			),
		).rejects.toThrow(/higher tier/);
	});
});
