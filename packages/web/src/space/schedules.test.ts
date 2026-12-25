import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	AGENTS,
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
import { SpaceSchedules } from "./schedules.ts";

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
	afterAll(async () => {
		// A run that was asked for here is done by the next host that starts over this database.
		if (!host) return;
		await host.sql`DELETE FROM schedules`;
		await host.sql`DELETE FROM schedule_runs`;
		await host.stop();
	});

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

	/** Does what is asked and then fails, as when the host goes away before it has written that down. */
	async function lost(space: string, body: object) {
		const runs = host.services.get(SCHEDULE_RUNS);
		const { update } = store;
		const { request } = runs;
		const gone = new Error("the host stopped");
		store.update = async (...args) => {
			await update.apply(store, args);
			throw gone;
		};
		runs.request = async (...args) => {
			await request.apply(runs, args);
			throw gone;
		};
		try {
			expect(await refused(space, body)).toMatchObject({ status: 500 });
		} finally {
			store.update = update;
			runs.request = request;
		}
	}
	/** Another version of the Space is live, with something else about it. */
	const renewed = (space: string) =>
		host.sql.begin(async (tx) => {
			await tx`INSERT INTO web_space_versions (team_id, owner_id, space_id, n, name, cloth, def, say)
				SELECT team_id, owner_id, space_id, 2, name, cloth, def, 'Newer' FROM web_space_versions
				WHERE space_id = ${space} AND n = 1`;
			await tx`UPDATE web_spaces SET cur = 2 WHERE id = ${space}`;
		});

	test("a run that was asked for has its first answer, whatever version is live by then", async () => {
		const id = await scheduled();
		const space = await showing(id);
		const body = act("run");
		await lost(space, body);
		await renewed(space);
		expect(await refused(space, act("run"))).toMatchObject({ code: "changed" });
		expect(await refused(space, { ...body, act: "pause" })).toMatchObject({
			code: "reused",
		});
		expect(await host.press(space, body)).toEqual({});
		expect(await shown(space, id)).toMatchObject({ asked: "waiting" });
		expect(await host.press(space, body)).toEqual({});
		const waiting = () =>
			host.sql`SELECT request_id FROM schedule_runs WHERE schedule_id = ${id}`;
		expect(await waiting()).toHaveLength(1);

		// A refusal is an answer too, and one that was never asked for is no run.
		const second = act("run", { version: 2 });
		await lost(space, second);
		await host.sql`UPDATE schedule_runs SET state = 'ended' WHERE schedule_id = ${id} AND state = 'waiting'`;
		expect(await refused(space, second)).toMatchObject({ code: "asked" });
		const third = act("run", { version: 2 });
		const { request } = host.services.get(SCHEDULE_RUNS);
		host.services.get(SCHEDULE_RUNS).request = () =>
			Promise.reject(new Error("the host stopped"));
		try {
			expect(await refused(space, third)).toMatchObject({ status: 500 });
		} finally {
			host.services.get(SCHEDULE_RUNS).request = request;
		}
		expect(await host.press(space, third)).toEqual({});
		expect(await waiting()).toHaveLength(3);
	});

	test("a late answer about an older run does not hide the one asked for since", async () => {
		const id = await scheduled();
		const space = await showing(id);
		const first = act("run");
		await lost(space, first);
		await host.sql`UPDATE schedule_runs SET state = 'ended' WHERE schedule_id = ${id}`;
		await host.press(space, act("run"));
		expect(await shown(space, id)).toMatchObject({ asked: "waiting" });
		expect(await host.press(space, first)).toEqual({});
		expect(await shown(space, id)).toMatchObject({ asked: "waiting" });
	});

	test("a pause or resume that is asked again does not undo what was changed since", async () => {
		const id = await scheduled();
		const space = await showing(id);
		const pause = act("pause");
		await lost(space, pause);
		expect(await store.get(id)).toMatchObject({ paused: true });
		// Nothing was changed since: it is done, and told so.
		expect(await host.press(space, pause)).toEqual({});

		const resume = act("resume");
		await lost(space, resume);
		await host.press(space, act("pause"));
		await host.sql`UPDATE web_space_asked_acts SET at = at - interval '1 minute'`;
		expect(await refused(space, resume)).toMatchObject({ code: "changed" });
		expect(await store.get(id)).toMatchObject({ paused: true });

		const again = act("pause");
		await host.press(space, act("resume"));
		await lost(space, again);
		await host.press(space, act("resume"));
		await host.sql`UPDATE web_space_asked_acts SET at = at - interval '1 minute'`;
		await renewed(space);
		expect(await refused(space, again)).toMatchObject({ code: "changed" });
		expect((await store.get(id))?.paused).toBeFalsy();
	});

	test("the same pause twice at once is one, and one that was refused can be asked again", async () => {
		const id = await scheduled();
		const space = await showing(id);
		const { update } = store;
		store.update = async (...args) => {
			await Bun.sleep(150);
			return update.apply(store, args);
		};
		const pause = act("pause");
		try {
			expect(
				await Promise.all([host.press(space, pause), host.press(space, pause)]),
			).toEqual([{}, {}]);
		} finally {
			store.update = update;
		}
		expect(await store.get(id)).toMatchObject({ paused: true });

		const resume = act("resume");
		store.update = async () => undefined;
		try {
			expect(await refused(space, resume)).toMatchObject({ code: "gone" });
		} finally {
			store.update = update;
		}
		expect(await host.press(space, resume)).toEqual({});
		expect((await store.get(id))?.paused).toBeFalsy();
	});

	test("an act whose end nobody knows says nothing of a schedule that is another person's by now", async () => {
		const id = await scheduled();
		const space = await showing(id);
		const pause = act("pause");
		await lost(space, pause);
		const given = (to: string) =>
			host.sql`UPDATE schedules SET created_by_id = ${to} WHERE id = ${id}`;
		await given(OTHER);
		expect(await refused(space, pause)).toMatchObject({
			status: 409,
			code: "gone",
		});
		await given(OWNER);
		expect(await host.press(space, pause)).toEqual({});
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

	test("one whose creator the host's identities know as him by another id is his as well", async () => {
		const id = String(await scheduled({ createdById: "4711" }));
		const known = (is: string) =>
			// SAFETY: a schedule asks only these of the host.
			new SpaceSchedules({
				schedules: store,
				identity: { principal: async () => ({ id: is }) },
				agents: host.services.get(AGENTS),
				database: host.sql,
				changed: () => undefined,
			} as unknown as ConstructorParameters<typeof SpaceSchedules>[0]);
		const press = (is: string) =>
			known(is).act(OWNER, id, "pause", crypto.randomUUID());
		expect(await known(OTHER).view(OWNER, id)).toBeNull();
		await expect(press(OTHER)).rejects.toMatchObject({ code: "gone" });
		expect(await known(OWNER).view(OWNER, id)).toMatchObject({
			title: "Morning look",
		});
		expect(await press(OWNER)).toEqual({ schedule: Number(id) });
		expect(await store.get(Number(id))).toMatchObject({ paused: true });
	});

	test("one that is still paused after all is not told as going on", async () => {
		const id = await scheduled();
		const space = await showing(id);
		await host.press(space, act("pause"));
		const { update } = store;
		store.update = async () => store.get(id);
		try {
			expect(await refused(space, act("resume"))).toMatchObject({
				status: 409,
				code: "changed",
			});
		} finally {
			store.update = update;
		}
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
