import { afterAll, beforeAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { migrate } from "../../db/migrations.ts";
import {
	describeDb,
	openTestStore,
	type TestStore,
} from "../../testing/database.ts";
import { parseRecurrence } from "./recurrence.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import {
	type NewSchedule,
	PgScheduleStore,
	type ScheduleChange,
	scheduleDatabase,
} from "./schedule-store.ts";
import { callScheduleTool } from "./schedule-tools.ts";

describeDb("what a pause was made for", () => {
	let store: TestStore<PgScheduleStore>;
	let sql: SQL;
	const channel = "web:paused-for";
	const base: NewSchedule = {
		channel,
		target: "open",
		title: "Check",
		prompt: "Read",
		createdById: "a",
		createdByName: "A",
		createdTier: "owner",
		recurrence: parseRecurrence({ time: "12:00" }, new Date()),
		nextRun: new Date(Date.now() + 3_600_000),
	};
	const made = async () => (await store.create(base)).id;
	const change = (id: number, what: ScheduleChange) =>
		store.update(channel, id, what);
	const pause = (id: number, pausedFor?: string) =>
		change(id, { paused: true, ...(pausedFor && { pausedFor }) });
	const resume = (id: number, pausedFor?: string) =>
		change(id, { paused: false, ...(pausedFor && { pausedFor }) });
	const stands = async (id: number) => {
		const { paused = false, pausedFor } = (await store.get(id)) ?? {};
		return [paused, pausedFor];
	};

	beforeAll(async () => {
		store = await openTestStore(PgScheduleStore);
		sql = scheduleDatabase(store);
	});
	afterAll(async () => store.close());

	test("is kept with the pause, ends it alone, and goes with it", async () => {
		const id = await made();
		const before = await store.get(id);
		expect(await pause(id, "one")).toMatchObject({
			paused: true,
			pausedFor: "one",
		});
		const paused = await store.get(id);
		// A run that is under way still belongs to the same schedule.
		expect(paused && revisionOf(paused)).toBe(before && revisionOf(before));
		expect((await resume(id, "other"))?.paused).toBe(true);
		expect(await stands(id)).toEqual([true, "one"]);
		const back = await resume(id, "one");
		expect([back?.paused, back?.pausedFor]).toEqual([undefined, undefined]);
		expect(await stands(id)).toEqual([false, undefined]);
	});

	test("is of the pause that stands, and not of another one asked for later", async () => {
		const id = await made();
		await pause(id, "one");
		expect((await pause(id, "two"))?.pausedFor).toBe("one");
		const byHand = await made();
		await pause(byHand);
		expect((await pause(byHand, "one"))?.pausedFor).toBeUndefined();
		expect((await resume(byHand, "one"))?.paused).toBe(true);
	});

	test("is gone once somebody pauses it by hand, or resumes and pauses it again", async () => {
		const [still, again] = [await made(), await made()];
		for (const id of [still, again]) await pause(id, "one");
		await pause(still);
		await resume(again);
		await pause(again);
		for (const id of [still, again]) {
			expect(await stands(id)).toEqual([true, undefined]);
			expect((await resume(id, "one"))?.paused).toBe(true);
			expect(await stands(id)).toEqual([true, undefined]);
		}
	});

	test("stays with a paused one that is edited, and changes nothing where the pause is another's", async () => {
		const id = await made();
		await pause(id, "one");
		expect((await change(id, { title: "Edited" }))?.pausedFor).toBe("one");
		await change(id, { paused: false, pausedFor: "two", title: "Never" });
		expect(await store.get(id)).toMatchObject({
			title: "Edited",
			paused: true,
			pausedFor: "one",
		});
	});

	test("of two at once, one by hand and one for something, the hand wins", async () => {
		for (let round = 0; round < 10; round++) {
			const id = await made();
			await Promise.all([pause(id, "one"), pause(id)]);
			expect(await stands(id)).toEqual([true, undefined]);
		}
	});

	test("no knight is told of it", async () => {
		const id = await made();
		await pause(id, "zz-secret");
		const ctx = {
			store,
			channel,
			author: { principalId: "a", id: "a", name: "A", tier: "owner" },
			now: new Date(),
			target: {
				name: "open",
				label: () => "Open",
				schedules: { perChannel: 50, promptChars: 2000, aheadDays: 90 },
			},
		} as unknown as Parameters<typeof callScheduleTool>[0];
		for (const [name, input] of [
			["schedule_list", {}],
			["schedule_list", { id }],
			["schedule_update", { id, title: "Other" }],
		] as const)
			expect(await callScheduleTool(ctx, name, input)).not.toContain(
				"zz-secret",
			);
		expect(JSON.stringify(await store.summaries())).not.toContain("zz-secret");
	});

	test("a host from before it goes on with the table, and leaves no mark behind", async () => {
		await migrate(sql, PgScheduleStore.migrations());
		const id = await made();
		await pause(id, "one");
		// What such a host writes when somebody resumes, and pauses later on.
		await sql`UPDATE schedules SET paused = false WHERE id = ${id}`;
		await sql`UPDATE schedules SET paused = true WHERE id = ${id}`;
		expect(await stands(id)).toEqual([true, undefined]);
	});
});
