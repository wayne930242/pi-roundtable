import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { describeDb, silentLogger } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import {
	OTHER,
	OWNER,
	type SpaceHost,
	spaceHost,
	watch,
} from "../testing/space-host.ts";
import { seedSpace } from "../testing/space-seed.ts";
import { daysBefore } from "./clock.ts";
import { health } from "./example/health.ts";
import { SpaceSources } from "./sources.ts";
import type { Query, SpaceDef, SpaceSource } from "./types.ts";

const today = "2026-03-03";
const day = (n: number) => daysBefore(today, n);
const direct = (days: number): Query => ({
	from: "source:watch.sleep",
	days,
	pick: "rows",
});
function reading(query: Query): SpaceDef {
	return {
		...health,
		queries: { nights: query },
		pages: [
			{
				id: "one",
				name: "Nights",
				main: ["chart"],
				side: [],
				els: {
					chart: { type: "Chart", props: { query: "nights", form: "bars" } },
				},
			},
		],
	};
}

describeDb("a source that answers a few days at a time", () => {
	let host: SpaceHost;
	const hosts: SpaceSources[] = [];
	beforeAll(async () => {
		host = await spaceHost({ spaces: { sources: [{ ...watch, days: 7 }] } });
	}, 30_000);
	afterEach(async () => {
		for (const one of hosts.splice(0)) await one.stop();
	});
	afterAll(async () => host?.stop());

	test("the owner's data route reports an incomplete range until older days arrive", async () => {
		const id = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [health],
		});
		await host.data(id);
		const copy = await until(async () => {
			const { sources } = await host.data(id);
			return sources.watch?.busy ? undefined : sources.watch;
		});
		expect(copy.at).not.toBeNull();
		expect(copy.filling).toBe(true);
	});

	async function setup(days = 5) {
		const { sql } = host;
		const team = crypto.randomUUID();
		const seed = (query: Query, owner = OWNER) =>
			seedSpace(sql, { team, owner, defs: [reading(query)] });
		const space = await seed(direct(7));
		const calls: [string, string, string][] = [];
		const notifications: string[] = [];
		let now = Date.parse(`${today}T12:00:00Z`);
		const pauses = new Set<() => Promise<void>>();
		const clock = {
			now: () => now,
			later(ms: number, tick: () => Promise<void>) {
				expect(ms).toBe(30_000);
				pauses.add(tick);
				return () => pauses.delete(tick);
			},
		};
		const source: SpaceSource = {
			...watch,
			days,
			async read({ ownerId, from, to }) {
				calls.push([ownerId, from, to]);
				return answer(to);
			},
		};
		let answer = async (to: string) => ({ sleep: [{ day: to, value: 412 }] });
		const restart = () => {
			const next = new SpaceSources(
				{ database: sql, logger: silentLogger() },
				{ watch: source },
				({ owner }) => notifications.push(owner),
				undefined,
				undefined,
				clock,
			);
			hosts.push(next);
			return next;
		};
		let sources = restart();
		const copies = (owner = OWNER, days = 14) =>
			sources.copies(sql, { team, owner }, ["watch"], [direct(days)]);
		const open = async (owner = OWNER) =>
			sources.refreshOld({ team, owner }, await copies(owner));
		const select = async (days: number) =>
			sources.refreshOld({ team, owner: OWNER }, await copies(OWNER, days), {
				space,
				version: 1,
				queries: [["nights", direct(days)]],
			});
		const told = (n: number) =>
			until(async () => notifications.length >= n || undefined);
		const step = async () => {
			const [tick] = pauses;
			if (!tick) throw new Error("no next batch scheduled");
			pauses.delete(tick);
			now += 30_000;
			await tick();
		};
		return {
			team,
			space,
			seed,
			calls,
			pauses,
			copies,
			open,
			select,
			step,
			told,
			notifications,
			answer: (read: typeof answer) => {
				answer = read;
			},
			stop: () => sources.stop(),
			restart: () => {
				sources = restart();
			},
		};
	}

	test("the first three days are kept at once; each successful batch changes the page's coverage", async () => {
		const f = await setup();
		await f.open();
		await f.told(1);
		expect(f.calls).toEqual([[OWNER, day(2), today]]);
		expect((await f.copies()).watch?.filling).toBe(true);
		expect((await f.copies(OWNER, 3)).watch).not.toHaveProperty("filling");
		const rows: { value: number }[] =
			await host.sql`SELECT value FROM web_space_series WHERE team_id = ${f.team}`;
		expect(rows.map(({ value }) => value)).toEqual([412]);
		await f.step();
		await f.told(2);
		expect((await f.copies(OWNER, 7)).watch).not.toHaveProperty("filling");
		expect((await f.copies()).watch?.filling).toBe(true);
		await f.step();
		await f.told(3);
		await f.step();
		await f.told(4);
		expect(f.calls.slice(1)).toEqual([
			[OWNER, day(7), day(3)],
			[OWNER, day(12), day(8)],
			[OWNER, day(13), day(13)],
		]);
		expect((await f.copies()).watch).not.toHaveProperty("filling");
		if (f.pauses.size) await f.step();
		expect(f.notifications).toHaveLength(4);
		expect(f.pauses.size).toBe(0);
	});

	test("the longest live query includes onDays, not another owner, another source or the archive", async () => {
		const f = await setup(100);
		await f.seed({
			...direct(18),
			from: "source:other.sleep",
			onDays: {
				from: "source:watch.sleep",
				all: [{ f: "value", op: "gt", v: 0 }],
			},
		});
		await f.seed({ ...direct(27), from: "source:other.sleep" });
		await f.seed(direct(50), OTHER);
		const old = await f.seed(direct(90));
		await f.open();
		await f.told(1);
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${old}`;
		await f.step();
		await f.told(2);
		expect(f.calls[1]).toEqual([OWNER, day(17), day(3)]);
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE team_id = ${f.team}`;
		if (f.pauses.size) await f.step();
		expect(f.calls).toHaveLength(2);
	});

	test("a failure stops filling, and an open after the backoff retries the missed batch", async () => {
		const f = await setup();
		await f.open();
		await f.told(1);
		f.answer(async () => {
			throw new Error("offline");
		});
		await f.step();
		await f.told(2);
		expect((await f.open()).watch).toMatchObject({
			failed: true,
			filling: true,
		});
		expect(f.pauses.size).toBe(0);
		expect(f.calls).toHaveLength(2);
		await host.sql`UPDATE web_space_sources SET asked_at = clock_timestamp() - interval '6 minutes',
			answered_at = clock_timestamp() - interval '7 minutes' WHERE team_id = ${f.team}`;
		f.answer(async () => ({ sleep: [] }));
		await f.open();
		await f.told(3);
		await f.step();
		await f.told(4);
		// A refused five-day range is retried two days at a time.
		expect(f.calls[3]).toEqual([OWNER, day(4), day(3)]);
		expect((await f.copies()).watch).not.toHaveProperty("failed");
	});

	test("another owner gets a turn; a busy tick yields without losing its place", async () => {
		const f = await setup();
		await f.seed(direct(10), OTHER);
		await f.open();
		await f.told(1);
		const slow = Promise.withResolvers<{
			sleep: { day: string; value: number }[];
		}>();
		f.answer(() => slow.promise);
		await f.open(OTHER);
		await until(async () => f.calls[1]);
		expect(f.calls[1]).toEqual([OTHER, day(2), today]);
		await f.step();
		expect(f.calls).toHaveLength(2);
		slow.resolve({ sleep: [] });
		await f.told(2);
		await f.step();
		await f.told(3);
		expect(f.calls[2]).toEqual([OWNER, day(7), day(3)]);
	});

	test("a longer chart selection extends an active fill and skips successful islands", async () => {
		const f = await setup(30);
		await f.open();
		await f.told(1);
		await host.sql`INSERT INTO web_space_source_asks (team_id, owner_id, source, lease, first_day, last_day, series)
			SELECT team_id, owner_id, source, ${crypto.randomUUID()}, ${day(10)}::text::date, ${day(8)}::text::date, series
			FROM web_space_source_asks WHERE team_id = ${f.team}`;
		await f.select(24);
		await f.step();
		await f.told(2);
		await f.step();
		await f.told(3);
		expect(f.calls.slice(1)).toEqual([
			[OWNER, day(7), day(3)],
			[OWNER, day(23), day(11)],
		]);
	});

	test("a stop during a read leaves the batch unasked and ready on restart", async () => {
		const f = await setup();
		await f.open();
		await f.told(1);
		f.answer(() => new Promise(() => {}));
		await f.step();
		await until(async () => f.calls[1]);
		await f.stop();
		f.restart();
		f.answer(async () => ({ sleep: [] }));
		await f.open();
		await f.step();
		await f.told(3);
		expect(f.calls[2]).toEqual([OWNER, day(7), day(3)]);
	});

	test("a stop cancels the pause; opening a fresh copy after restart resumes at the next gap", async () => {
		const f = await setup();
		await f.open();
		await f.told(1);
		await f.step();
		await f.told(2);
		await f.stop();
		expect(f.pauses.size).toBe(0);
		// Each series row gets its own clock_timestamp() after the lease is answered.
		await host.sql`UPDATE web_space_series SET at = at + interval '1 second' WHERE team_id = ${f.team}`;
		f.restart();
		await f.open();
		await f.open();
		expect(f.pauses.size).toBe(1);
		await f.step();
		await f.told(3);
		expect(f.calls[2]).toEqual([OWNER, day(12), day(8)]);
	});
});
