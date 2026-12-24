import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	type NewSchedule,
	SCHEDULE_RUNS,
	SCHEDULES,
	type ScheduleStore,
} from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import {
	OTHER,
	OWNER,
	pressing,
	type SpaceHost,
	spaceHost,
} from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import { health } from "./example/health.ts";

describeDb("a schedule in a Space", () => {
	let host: SpaceHost;
	let store: ScheduleStore;
	const scheduled = async (more: Partial<NewSchedule> = {}) =>
		(
			await store.create({
				channel: "app:agent.health",
				target: "owner",
				title: "Morning look",
				prompt: "Look at the night.",
				createdById: OWNER,
				createdByName: "Owner",
				createdTier: "owner",
				nextRun: new Date(Date.now() + 86_400_000),
				recurrence: { kind: "weekly", weekdays: ["mon"], time: "07:00" },
				...more,
			})
		).id;
	/** A Space whose `recovery` part shows this schedule. */
	function showing(schedule: number | string) {
		const def = structuredClone(health);
		const part = def.pages[0]?.els.recovery;
		if (part) part.props = { schedule: String(schedule) };
		return seedSpace(host.sql, { team: host.team, owner: OWNER, defs: [def] });
	}
	const shown = async (space: string, id: number) =>
		(await host.view(space)).schedules[String(id)];
	const act = (what: string, more = {}) =>
		pressing("recovery", { act: what, ...more });
	const refused = (space: string, body: object) =>
		host.refused(host.request(`/${space}/press`, "POST", body));

	beforeAll(async () => {
		host = await spaceHost();
		store = host.services.get(SCHEDULES);
	}, 30_000);
	afterAll(async () => host?.stop());

	test("its creator pauses and resumes it, and nothing else of it changes", async () => {
		const id = await scheduled();
		const space = await showing(id);
		const before = await store.get(id);
		expect(await shown(space, id)).toEqual({
			title: "Morning look",
			nextRun: expect.any(String),
		});
		const pause = act("pause", { paused: false, prompt: "Something else" });
		expect(await host.press(space, pause)).toEqual({});
		expect(await shown(space, id)).toMatchObject({
			paused: true,
			nextRun: null,
		});
		expect(await store.get(id)).toMatchObject({
			title: before?.title,
			prompt: before?.prompt,
			recurrence: before?.recurrence,
		});
		await host.press(space, act("resume"));
		expect(await shown(space, id)).not.toHaveProperty("paused");
		// The pause was answered before: its id does not pause it again.
		expect(await host.press(space, pause)).toEqual({});
		expect(await shown(space, id)).not.toHaveProperty("paused");
	});

	test("one press asks for one run, however often it comes, and every refusal has its own code", async () => {
		const id = await scheduled();
		const space = await showing(id);
		const body = act("run");
		await Promise.all([host.press(space, body), host.press(space, body)]);
		expect(await host.press(space, body)).toEqual({});
		const runs = host.services.get(SCHEDULE_RUNS);
		expect(await runs.find(body.requestId)).toMatchObject({
			schedule: id,
			by: OWNER,
			state: "waiting",
		});
		expect(await shown(space, id)).toMatchObject({ asked: "waiting" });
		expect(await refused(space, act("run"))).toMatchObject({
			status: 409,
			code: "asked",
		});

		const other = await showing(await scheduled());
		await host.press(other, act("pause"));
		expect(await refused(other, act("run"))).toMatchObject({ code: "paused" });
		const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
		const single = await showing(
			await scheduled({ recurrence: { kind: "once", date, time: "07:00" } }),
		);
		expect(await refused(single, act("run"))).toMatchObject({ code: "once" });
	});

	test("one whose only time has passed does not go on", async () => {
		const id = await scheduled({
			nextRun: new Date("2026-01-01T07:00:00Z"),
			recurrence: { kind: "once", date: "2026-01-01", time: "07:00" },
		});
		const space = await showing(id);
		await host.press(space, act("pause"));
		expect(await refused(space, act("resume"))).toMatchObject({
			status: 409,
			code: "passed",
		});
		expect(await store.get(id)).toMatchObject({ paused: true });
	});

	test("one of another person, of nobody or of no number is not there, for looking and for pressing", async () => {
		const his = await scheduled({ createdById: OTHER, createdByName: "Other" });
		const strangers = await scheduled({ createdById: "someone-gone" });
		for (const id of [his, strangers, 999_999_999, "daily-recovery"]) {
			const space = await showing(id);
			expect((await host.view(space)).schedules).toEqual({
				[String(id)]: null,
			});
			for (const what of ["pause", "resume", "run"]) {
				const body = act(what);
				expect(await refused(space, body)).toMatchObject({
					status: 409,
					code: "gone",
				});
				const runs = host.services.get(SCHEDULE_RUNS);
				expect(await runs.find(body.requestId)).toBeUndefined();
			}
		}
		for (const id of [his, strangers])
			expect((await store.get(id))?.paused).toBeFalsy();
	});

	test("a store that knows no pause says so, and an archived Space presses nothing", async () => {
		const id = await scheduled();
		const space = await showing(id);
		const { update } = store;
		store.update = (channel, number, { paused: _, ...change }) =>
			update.call(store, channel, number, change);
		try {
			expect(await refused(space, act("pause"))).toMatchObject({
				status: 409,
				code: "no_pause",
			});
		} finally {
			store.update = update;
		}
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${space}`;
		expect(await refused(space, act("pause"))).toMatchObject({
			code: "archived",
		});
		expect((await store.get(id))?.paused).toBeFalsy();
	});
});
