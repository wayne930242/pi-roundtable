import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { describeDb, silentLogger } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import {
	OTHER,
	OWNER,
	pressing,
	type SpaceHost,
	spaceHost,
	watch,
} from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import { dayOf, daysBefore } from "./clock.ts";
import { health } from "./example/health.ts";
import { LIMITS } from "./limits.ts";
import { type Lease, numbersOf, SpaceSources } from "./sources.ts";
import type { SpaceSource } from "./types.ts";

type Asked = Parameters<SpaceSource["read"]>[0];
type Numbers = Awaited<ReturnType<SpaceSource["read"]>>;

const today = () => dayOf(new Date().toISOString(), "UTC");
const ALL = Object.keys(watch.series);

test("only finite numbers of the series and the days asked for are kept", () => {
	const ask = { source: watch, from: "2026-01-01", to: "2026-01-31" };
	const good = { day: "2026-01-31", value: 410 };
	const { numbers, dropped } = numbersOf(
		{
			sleep: [
				good,
				{ day: "2026-01-30", value: Number.NaN },
				{ day: "2026-01-30", value: Number.POSITIVE_INFINITY },
				{ day: "2026-01-30", value: "410" },
				// After today, before the first day asked for, no day of any month, and a time.
				{ day: "2026-02-01", value: 1 },
				{ day: "2025-12-31", value: 1 },
				{ day: "2026-01-32", value: 1 },
				{ day: "2026-01-30T00:00:00Z", value: 1 },
				{ value: 1 },
				null,
			],
			hrv: "many",
			mood: [good],
			constructor: [good],
		},
		ask,
	);
	expect(numbers).toEqual([{ series: "sleep", ...good }]);
	expect(dropped).toBe(12);
	for (const none of [null, undefined, "x", [good]])
		expect(() => numbersOf(none, ask)).toThrow();
	expect(numbersOf({}, ask)).toEqual({ numbers: [], dropped: 0 });
});

describeDb("the numbers a host reads elsewhere", () => {
	let host: SpaceHost;
	let asked: Asked[];
	/** What the watch does when it is asked. */
	let answer: (ask: Asked) => Promise<Numbers>;
	const source: SpaceSource = {
		...watch,
		read(ask) {
			asked.push(ask);
			return answer(ask);
		},
	};
	const seeded = (owner = OWNER) =>
		seedSpace(host.sql, { team: host.team, owner, defs: [health] });
	const copyOf = async (space: string) =>
		(await host.data(space)).sources.watch;
	/** The copy as it stands once nobody asks the watch any more. */
	const settled = (space: string) =>
		until(async () => {
			const copy = await copyOf(space);
			return copy?.busy ? undefined : copy;
		});
	const kept = async (owner = OWNER) =>
		(await host.sql`SELECT series, day::text, value FROM web_space_series
			WHERE team_id = ${host.team} AND owner_id = ${owner} ORDER BY series, day`) as {
			series: string;
			day: string;
			value: number;
		}[];
	/** Makes the copy so many minutes older, last asked for as far as `through`. */
	async function age(minutes: number, through = today()) {
		const whose = host.sql`team_id = ${host.team} AND owner_id = ${OWNER}`;
		await host.sql`UPDATE web_space_sources SET through = ${through}::text::date,
			asked_at = asked_at - make_interval(mins => ${minutes}),
			answered_at = answered_at - make_interval(mins => ${minutes}) WHERE ${whose}`;
		await host.sql`UPDATE web_space_series SET at = at - make_interval(mins => ${minutes})
			WHERE ${whose}`;
	}

	beforeAll(async () => {
		host = await spaceHost({ spaces: { sources: [source] } });
	}, 30_000);
	beforeEach(async () => {
		asked = [];
		answer = async () => ({ sleep: [{ day: today(), value: 410 }] });
		await host.sql`DELETE FROM web_space_sources WHERE team_id = ${host.team}`;
		await host.sql`DELETE FROM web_space_series WHERE team_id = ${host.team}`;
	});
	afterAll(async () => host?.stop());

	test("opening a Space with no copy asks for all days a query can look back on, and does not wait", async () => {
		const space = await seeded();
		let finish = () => {};
		answer = () =>
			new Promise((resolve) => {
				finish = () => resolve({ sleep: [{ day: today(), value: 410 }] });
			});
		const page = await host.page();
		expect(await copyOf(space)).toEqual({
			name: watch.name,
			at: null,
			when: "",
			busy: true,
		});
		await until(async () => asked[0]);
		// Nothing but the owner, the ids of the series and the days: no word of a page.
		const { signal, ...ask } = asked[0] as Asked;
		expect(signal).toBeInstanceOf(AbortSignal);
		expect(ask).toEqual({
			ownerId: OWNER,
			series: ALL,
			from: daysBefore(today(), LIMITS.days - 1),
			to: today(),
		});
		page.frames.length = 0;
		finish();
		// The page is told, and has the number when it reads again.
		await until(async () =>
			page.frames.some(
				(frame) => frame.type === "spaces" && frame.ids.includes(space),
			)
				? true
				: undefined,
		);
		const { answers, sources } = await host.data(space);
		expect(answers.sleep_last?.value).toBe(410);
		expect(sources.watch).not.toHaveProperty("busy");
		expect(sources.watch?.at).not.toBeNull();
		expect(asked).toHaveLength(1);
	});

	test("a copy is asked for again after an hour, from the last three days it has on", async () => {
		const space = await seeded();
		await copyOf(space);
		await settled(space);
		await age(59);
		expect(await copyOf(space)).not.toHaveProperty("busy");
		expect(asked).toHaveLength(1);
		const through = daysBefore(today(), 5);
		await age(2, through);
		expect(await copyOf(space)).toMatchObject({ busy: true });
		await settled(space);
		expect(asked).toHaveLength(2);
		expect(asked[1]).toMatchObject({
			from: daysBefore(through, 2),
			to: today(),
			series: ALL,
		});
	});

	test("a press asks now, with nothing of what the page sent", async () => {
		const space = await seeded();
		await copyOf(space);
		await settled(space);
		const body = pressing("nums", {
			source: "other",
			series: ["mood"],
			from: "1999-01-01",
			ownerId: OTHER,
		});
		expect(await host.press(space, body)).toEqual({});
		await settled(space);
		expect(asked).toHaveLength(2);
		const { signal: _, ...ask } = asked[1] as Asked;
		expect(ask).toEqual({
			ownerId: OWNER,
			series: ALL,
			from: daysBefore(today(), 2),
			to: today(),
		});
		// The same press again was answered before.
		expect(await host.press(space, body)).toEqual({});
		await settled(space);
		expect(asked).toHaveLength(2);
	});

	test("days that a source had not yet when it answered are asked for until they come", async () => {
		const space = await seeded();
		const late = daysBefore(today(), 6);
		answer = async () => ({ sleep: [{ day: late, value: 400 }] });
		await copyOf(space);
		await settled(space);
		await host.press(space, pressing("nums"));
		await settled(space);
		expect(asked[1]).toMatchObject({ from: daysBefore(late, 2), to: today() });
	});

	test("a source that fails leaves the last good copy, says since when, and is not asked at every look", async () => {
		const space = await seeded();
		await copyOf(space);
		const { at } = await settled(space);
		const before = await kept();
		for (const fails of [
			async () => Promise.reject(new Error("no route to the watch")),
			async () => ({ sleep: [{ day: today(), value: Number.NaN }] }),
			async () => null as unknown as Numbers,
			() => {
				throw new Error("not even a promise");
			},
		]) {
			answer = fails;
			await host.press(space, pressing("nums"));
			expect(await settled(space)).toEqual({
				name: watch.name,
				at,
				when: expect.stringMatching(/\d/),
				failed: true,
			});
		}
		expect(await kept()).toEqual(before);
		const tries = asked.length;
		await age(120);
		await host.sql`UPDATE web_space_sources SET asked_at = clock_timestamp() - interval '1 minute'
			WHERE team_id = ${host.team}`;
		expect(await copyOf(space)).toMatchObject({ failed: true });
		expect(asked).toHaveLength(tries);
		answer = async () => ({ sleep: [{ day: today(), value: 400 }] });
		await host.press(space, pressing("nums"));
		expect(await settled(space)).not.toHaveProperty("failed");
		expect((await kept()).at(-1)?.value).toBe(400);
	});

	test("two processes and two owners never ask one source at once", async () => {
		const [mine, his] = [
			{ team: host.team, owner: OWNER },
			{ team: host.team, owner: OTHER },
		];
		const processes = [1, 2].map(
			() =>
				new SpaceSources(
					{ database: host.sql, logger: silentLogger() },
					{ watch: source },
					() => undefined,
				),
		);
		const take = (whose: typeof mine) =>
			Promise.all(
				processes.map((one) =>
					host.sql.begin((tx) => one.lease(tx, whose, "watch", "now")),
				),
			);
		const leases = (await take(mine)).filter((one) => one !== undefined);
		expect(leases).toHaveLength(1);
		expect(await take(his)).toEqual(["busy", "busy"]);
		// One that never came back lets go by itself.
		await host.sql`UPDATE web_space_sources SET until = clock_timestamp() - interval '1 second'
			WHERE team_id = ${host.team}`;
		expect((await take(his)).filter((one) => one !== "busy")).toHaveLength(2);
	});

	test("an answer that takes too long is none, also when it comes in the end", async () => {
		let late = () => {};
		answer = () =>
			new Promise((resolve) => {
				late = () => resolve({ sleep: [{ day: today(), value: 1 }] });
			});
		let over = () => {};
		const told = new Promise<void>((resolve) => {
			over = resolve;
		});
		const whose = { team: host.team, owner: OWNER };
		const sources = new SpaceSources(
			{ database: host.sql, logger: silentLogger() },
			{ watch: source },
			() => over(),
			40,
		);
		const lease = await host.sql.begin((tx) =>
			sources.lease(tx, whose, "watch", "now"),
		);
		sources.fetch(lease as Lease);
		await told;
		expect(asked[0]?.signal.aborted).toBe(true);
		late();
		await Bun.sleep(20);
		expect(await kept()).toEqual([]);
		expect(await sources.copies(host.sql, whose, ["watch"])).toMatchObject({
			watch: { at: null, failed: true },
		});
	});

	test("only the owner of a Space has a source asked, for himself, and not for one that is archived", async () => {
		const space = await seeded();
		for (const who of ["other", "member"]) {
			for (const [path, method, body] of [
				["", "GET", undefined],
				["/data", "GET", undefined],
				["/press", "POST", pressing("nums")],
			] as const) {
				const refused = await host.request(
					`/${space}${path}`,
					method,
					body,
					who,
				);
				expect(refused.status).toBe(404);
			}
		}
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${space}`;
		expect(await copyOf(space)).toMatchObject({ at: null });
		expect(
			await host.refused(
				host.request(`/${space}/press`, "POST", pressing("nums")),
			),
		).toMatchObject({ status: 409, code: "archived" });
		expect(asked).toEqual([]);
	});
});
