import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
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
const DAY_MS = 86_400_000;
/** Longer than any test here takes. */
const NEAR_MS = 15_000;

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
	/** Age the refresh and optionally the empty-day ledger. Backdating a number itself would
	 * turn a final reading into a provisional one without moving its calendar day. */
	async function age(minutes: number, empty = true) {
		const whose = host.sql`team_id = ${host.team} AND owner_id = ${OWNER}`;
		await host.sql`UPDATE web_space_sources SET
			asked_at = asked_at - make_interval(mins => ${minutes}),
			answered_at = answered_at - make_interval(mins => ${minutes}) WHERE ${whose}`;
		if (empty)
			await host.sql`UPDATE web_space_source_asks SET at = at - make_interval(mins => ${minutes}) WHERE ${whose}`;
	}
	/** Every series has a number for each day it was asked for, but for these days back from today. */
	const without =
		(...none: number[]) =>
		async ({ from, series }: Asked): Promise<Numbers> => {
			const days: { day: string; value: number }[] = [];
			for (let back = 0; daysBefore(today(), back) >= from; back += 1)
				if (!none.includes(back))
					days.push({ day: daysBefore(today(), back), value: 400 });
			return Object.fromEntries(series.map((id) => [id, days]));
		};
	/** Fetches again, and tells how many days back it was asked for. */
	async function pressed(space: string) {
		await host.press(space, pressing("nums"));
		await settled(space);
		const { from = "", to } = asked.at(-1) ?? {};
		expect(to).toBe(today());
		return (Date.parse(today()) - Date.parse(from)) / 86_400_000;
	}

	beforeAll(async () => {
		host = await spaceHost({ spaces: { sources: [source] } });
	}, 30_000);
	beforeEach(async () => {
		// The host and the database each have their own clock, so a test does not run into another day.
		const left = DAY_MS - (Date.now() % DAY_MS);
		if (left < NEAR_MS) await Bun.sleep(left + 100);
		asked = [];
		answer = async () => ({ sleep: [{ day: today(), value: 410 }] });
		await host.sql`DELETE FROM web_space_sources WHERE team_id = ${host.team}`;
		await host.sql`DELETE FROM web_space_series WHERE team_id = ${host.team}`;
		await host.sql`DELETE FROM web_space_source_asks WHERE team_id = ${host.team}`;
	}, 30_000);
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

	test("a copy is asked for again after an hour, for the last three days", async () => {
		const space = await seeded();
		await copyOf(space);
		await settled(space);
		await age(59, false);
		expect(await copyOf(space)).not.toHaveProperty("busy");
		expect(asked).toHaveLength(1);
		await age(2, false);
		expect(await copyOf(space)).toMatchObject({ busy: true });
		await settled(space);
		expect(asked).toHaveLength(2);
		expect(asked[1]).toMatchObject({
			from: daysBefore(today(), 2),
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

	test("a day without a number is asked for again, wherever it is, but not twice in 24 hours", async () => {
		const space = await seeded();
		answer = without(40, 90);
		await copyOf(space);
		await settled(space);
		expect(await pressed(space)).toBe(2);
		await age(23 * 60 + 50);
		expect(await pressed(space)).toBe(2);
		await age(15);
		expect(await pressed(space)).toBe(90);
		expect(await pressed(space)).toBe(2);
		// The older one has come meanwhile, and only the other one is still missing.
		answer = without(40);
		await age(24 * 60);
		expect(await pressed(space)).toBe(90);
		await age(24 * 60);
		expect(await pressed(space)).toBe(40);
		answer = without();
		await age(24 * 60);
		expect(await pressed(space)).toBe(40);
		await age(24 * 60);
		expect(await pressed(space)).toBe(2);
	});

	test("the days that a late source has not yet come in a day, and a failure does not put them off", async () => {
		const space = await seeded();
		answer = without(0, 1, 2, 3, 4, 5);
		await copyOf(space);
		await settled(space);
		expect(await pressed(space)).toBe(2);
		await age(24 * 60);
		answer = async () => Promise.reject(new Error("no route to the watch"));
		expect(await pressed(space)).toBe(5);
		expect(await pressed(space)).toBe(5);
		answer = without();
		expect(await pressed(space)).toBe(5);
		expect(
			(await kept()).filter(({ series }) => series === "sleep"),
		).toHaveLength(LIMITS.days);
	});

	test("a series that the source did not have before is asked for from the first day on", async () => {
		const space = await seeded();
		answer = without();
		await copyOf(space);
		await settled(space);
		await host.sql`DELETE FROM web_space_series WHERE team_id = ${host.team} AND series = 'hrv'`;
		expect(await pressed(space)).toBe(2);
		await host.sql`UPDATE web_space_source_asks SET series = array_remove(series, 'hrv')
			WHERE team_id = ${host.team}`;
		expect(await pressed(space)).toBe(LIMITS.days - 1);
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
		const late = Promise.withResolvers<Numbers>();
		answer = () => late.promise;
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
		late.resolve({ sleep: [{ day: today(), value: 1 }] });
		await late.promise;
		expect(await kept()).toEqual([]);
		expect(await sources.copies(host.sql, whose, ["watch"])).toMatchObject({
			watch: { at: null, failed: true },
		});
	});

	test("an answer that comes after another one took over is not kept, and a host that stops ends its reads", async () => {
		const whose = { team: host.team, owner: OWNER };
		const firstDone = Promise.withResolvers<void>(),
			secondDone = Promise.withResolvers<void>();
		const [one, two] = [firstDone, secondDone].map(
			(done) =>
				new SpaceSources(
					{ database: host.sql, logger: silentLogger() },
					{ watch: source },
					() => done.resolve(),
				),
		) as [SpaceSources, SpaceSources];
		const take = (by: SpaceSources) =>
			host.sql.begin((tx) => by.lease(tx, whose, "watch", "now"));
		const first = await take(one);
		await host.sql`UPDATE web_space_sources SET until = clock_timestamp() - interval '1 second'
			WHERE team_id = ${host.team}`;
		const second = await take(two);
		one.fetch(first as Lease);
		await firstDone.promise;
		expect(asked).toHaveLength(1);
		expect(await kept()).toEqual([]);
		expect(await one.copies(host.sql, whose, ["watch"])).toMatchObject({
			watch: { at: null, busy: true },
		});

		answer = () => new Promise(() => undefined);
		two.fetch(second as Lease);
		const { signal } = await until(async () => asked[1]);
		expect(signal.aborted).toBe(false);
		two.stop();
		expect(signal.aborted).toBe(true);
		await secondDone.promise;
	});

	test("a source that heeds no signal is not asked again beside itself, for two minutes at most", async () => {
		const first = Promise.withResolvers<Numbers>();
		answer = () => first.promise;
		const whose = { team: host.team, owner: OWNER };
		let told = 0;
		const HOLD = 120_000;
		// Keep the source's own deadline independent of database latency. Each
		// timeout is released explicitly, including the two-minute grace period.
		const reads: AbortController[] = [],
			waits: AbortController[] = [];
		const clock = spyOn(Date, "now").mockReturnValue(Date.now());
		const timeout = AbortSignal.timeout.bind(AbortSignal);
		const timer = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			if (ms !== 40 && ms !== HOLD) return timeout(ms);
			const pending = new AbortController();
			(ms === 40 ? reads : waits).push(pending);
			return pending.signal;
		});
		try {
			const sources = new SpaceSources(
				{ database: host.sql, logger: silentLogger() },
				{ watch: source },
				() => {
					told += 1;
				},
				40,
				HOLD,
			);
			const fetch = async () => {
				const lease = await host.sql.begin((tx) =>
					sources.lease(tx, whose, "watch", "now"),
				);
				expect(lease).toBeObject();
				sources.fetch(lease as Lease);
			};
			const copy = async () =>
				(await sources.copies(host.sql, whose, ["watch"])).watch;
			const over = (times: number) =>
				until(async () => (told === times ? true : undefined));
			await fetch();
			await until(async () => asked[0]);
			reads[0]!.abort();
			await over(1);
			expect(await copy()).toMatchObject({ failed: true });

			// The second one waits for the end of the first, and is under way for the page meanwhile.
			// The same single call can still be in flight after the timeout.
			answer = async () => ({ sleep: [{ day: today(), value: 2 }] });
			await fetch();
			expect(await copy()).toMatchObject({ busy: true });
			expect(asked).toHaveLength(1);
			first.resolve({ sleep: [{ day: daysBefore(today(), 1), value: 1 }] });
			await over(2);
			expect(asked).toHaveLength(2);
			// The late first answer was discarded, only the second day is there.
			expect((await kept()).map(({ value }) => value)).toEqual([2]);
			answer = () => new Promise(() => undefined);

			// One that never ends does not stop it for good.
			await fetch();
			await until(async () => asked[2]);
			reads[2]!.abort();
			await over(3);
			await fetch();
			expect(asked).toHaveLength(3);
			expect(waits).toHaveLength(2);
			waits[1]!.abort();
			await until(async () => asked[3]);
			reads[3]!.abort();

			// Another process sees for how long this one may wait before it asks.
			await over(4);
			await fetch();
			const [row] =
				await host.sql`SELECT extract(epoch FROM until - asked_at) AS s
			FROM web_space_sources WHERE team_id = ${host.team}`;
			expect(Number(row.s)).toBeGreaterThan(30);
			sources.stop();
			await over(5);
			expect(asked).toHaveLength(4);
		} finally {
			timer.mockRestore();
			clock.mockRestore();
		}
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
