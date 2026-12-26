import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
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
import { dayOf, daysBefore } from "./clock.ts";
import { health } from "./example/health.ts";
import { shownDays } from "./source-days.ts";
import { SourceFills } from "./source-fills.ts";
import { SpaceSources } from "./sources.ts";
import type { Query, SpaceSource } from "./types.ts";

type Read = SpaceSource["read"];
const ref = "source:watch.sleep";
const query = (days: number): Query => ({ from: ref, days, pick: "rows" });
const night = (days: number) => ({
	...health,
	queries: { ...health.queries, more: query(days) },
});
const zone = "Asia/Taipei";

test("unbounded queries need their full history unless they ask for the last few rows", () => {
	const days = (q: Omit<Query, "from">) =>
		shownDays([{ from: ref, ...q }], "watch");
	expect(days({ pick: "rows" })).toBe(366);
	expect(days({ pick: "rows", order: "old", limit: 4 })).toBe(14);
	expect(days({ pick: "sum", of: "value" })).toBe(366);
	expect(days({ pick: "last" })).toBe(14);
	expect(days({ pick: "rows", limit: 6 })).toBe(14);
	expect(days({ pick: "rows", order: "new", limit: 33 })).toBe(33);
	expect(days({ pick: "rows", limit: 900 })).toBe(366);
});

test("an unbounded filtered query can match only an older day", () => {
	const all = [{ f: "value", op: "lt" as const, v: 300 }];
	for (const condition of [
		{ all },
		{ any: all },
		{ onDays: { from: ref, all } },
	]) {
		const last: Query = { from: ref, pick: "last", ...condition };
		expect(shownDays([last], "watch")).toBe(366);
		expect(shownDays([{ ...last, pick: "rows", limit: 3 }], "watch")).toBe(366);
		expect(shownDays([{ ...last, days: 7 }], "watch")).toBe(7);
	}
});

describeDb("the next visit to a daily source", () => {
	let host: SpaceHost;
	const started: { stop(): Promise<void> }[] = [];
	beforeAll(async () => {
		host = await spaceHost({ spaces: { sources: [{ ...watch, days: 7 }] } });
	}, 30_000);
	afterEach(async () => {
		for (const one of started.splice(0)) await one.stop();
	});
	afterAll(async () => host?.stop());

	async function fixture(limit: number | null = 7) {
		const team = crypto.randomUUID();
		const { sql } = host;
		const mine = { team, owner: OWNER };
		const space = await seedSpace(sql, { ...mine, defs: [night(30)] });
		const calls: { from: string; to: string; ownerId: string }[] = [];
		let now = Date.now();
		const today = dayOf(new Date(now).toISOString(), zone);
		const day = (back: number) => daysBefore(today, back);
		let read: Read = async () => ({});
		const source: SpaceSource = {
			...watch,
			series: { sleep: { name: "Sleep" } },
			...(limit && { days: limit }),
			read(ask) {
				calls.push(ask);
				return read(ask);
			},
		};
		const pauses = new Set<() => Promise<void>>();
		const clock = {
			now: () => now,
			later(_ms: number, run: () => Promise<void>) {
				pauses.add(run);
				return () => pauses.delete(run);
			},
		};
		const app = { database: sql, logger: silentLogger(), timeZone: zone };
		let told = 0;
		function start() {
			const sources = new SpaceSources(
				app,
				{ watch: source },
				() => {
					told++;
				},
				undefined,
				undefined,
				clock,
			);
			started.push(sources);
			return sources;
		}
		let sources = start();
		const copies = (owner = OWNER) =>
			sources.copies(sql, { team, owner }, ["watch"], [query(30)]);
		const open = async (owner = OWNER) =>
			sources.refreshOld({ team, owner }, await copies(owner));
		const press = async () => {
			const lease = await sql.begin((tx) =>
				sources.lease(tx, mine, "watch", "now"),
			);
			if (lease && lease !== "busy") sources.fetch(lease);
		};
		const idle = async () =>
			until(async () => {
				const busy =
					await sql`SELECT 1 FROM web_space_sources WHERE team_id=${team} AND until IS NOT NULL`;
				return (!busy.length && told >= calls.length && told > 0) || undefined;
			});
		const step = async () => {
			const [run] = pauses;
			if (!run) throw new Error("no next read");
			pauses.delete(run);
			await run();
		};
		const drain = async () => {
			for (let i = 0; i < 40 && pauses.size; i++) {
				await step();
				await idle();
			}
			expect(pauses.size).toBe(0);
		};
		const age = async (minutes: number) => {
			await sql`UPDATE web_space_sources SET asked_at = asked_at - make_interval(mins => ${minutes}), answered_at = answered_at - make_interval(mins => ${minutes}) WHERE team_id=${team}`;
			await sql`UPDATE web_space_source_asks SET at = at - make_interval(mins => ${minutes}) WHERE team_id=${team}`;
			await sql`UPDATE web_space_series SET at = at - make_interval(mins => ${minutes}) WHERE team_id=${team}`;
		};
		return {
			get sources() {
				return sources;
			},
			get told() {
				return told;
			},
			team,
			space,
			mine,
			app,
			clock,
			day,
			today,
			calls,
			pauses,
			copies,
			open,
			press,
			idle,
			step,
			drain,
			age,
			answer: (fn: Read) => {
				read = fn;
			},
			advance: (ms: number) => {
				now += ms;
			},
			restart: async () => {
				await sources.stop();
				sources = start();
			},
		};
	}

	for (const limit of [7, null])
		test(`a provisional value is replaced after a long absence (days: ${limit})`, async () => {
			const f = await fixture(limit);
			const { sql } = host;
			// Every other day is final. This one was fetched two local dates after it started.
			await sql`INSERT INTO web_space_series (team_id, owner_id, source, series, day, value, at)
			SELECT ${f.team}, ${OWNER}, 'watch','sleep', ${f.today}::text::date - n,
			CASE WHEN n = 4 THEN 100 ELSE 9000 END,
			CASE WHEN n = 4 THEN (${f.day(2)}::text::date + time '23:59') AT TIME ZONE ${zone} ELSE clock_timestamp() - interval '2 hours' END
			FROM generate_series(3,365) AS n`;
			f.answer(async ({ from, to }) => ({
				sleep:
					from <= f.day(4) && to >= f.day(4)
						? [{ day: f.day(4), value: 9000 }]
						: [],
			}));
			const before = await f.open();
			await f.idle();
			await f.drain();
			const [row] =
				await sql`SELECT value FROM web_space_series WHERE team_id=${f.team} AND day = ${f.day(4)}::text::date`;
			expect(row.value).toBe(9000);
			expect(before.watch?.filling).toBe(true);
			expect((await f.copies()).watch).not.toHaveProperty("filling");
		});

	test("a historical read does not renew today's timestamp or defer the hourly refresh", async () => {
		const f = await fixture();
		f.answer(async ({ to }) => ({ sleep: [{ day: to, value: 8 }] }));
		await f.open();
		await f.idle();
		await f.restart();
		await f.age(59);
		const before = (await f.open()).watch?.at;
		await f.step();
		await f.idle();
		expect((await f.copies()).watch?.at).toBe(before);
		f.advance(5 * 60_000);
		expect((await f.open()).watch?.busy).toBe(true);
		await f.idle();
		expect(f.calls.at(-1)?.to).toBe(f.today);
	});

	test("a press during a batch queues one newest read and shows work until it finishes", async () => {
		const f = await fixture();
		await f.open();
		await f.idle();
		const batch = Promise.withResolvers<Awaited<ReturnType<Read>>>();
		f.answer(() => batch.promise);
		await f.step();
		await until(async () => f.calls[1]);
		expect((await f.copies()).watch?.busy).toBeUndefined();
		await f.press();
		await f.press();
		expect((await f.copies()).watch?.busy).toBe(true);
		batch.resolve({});
		await until(async () => f.calls[2]);
		await f.idle();
		expect(f.calls).toHaveLength(3);
		expect(f.calls[2]?.to).toBe(f.today);
	});

	test("stop waits for a queued refresh handed off while its batch finishes", async () => {
		const f = await fixture();
		await f.open();
		await f.idle();
		const batch = Promise.withResolvers<Awaited<ReturnType<Read>>>();
		f.answer(() => batch.promise);
		await f.step();
		await until(async () => f.calls[1]);
		await f.press();
		const taken = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const take = f.sources.lease.bind(f.sources);
		const spy = spyOn(f.sources, "lease").mockImplementation(
			async (...args) => {
				const lease = await take(...args);
				taken.resolve();
				await release.promise;
				return lease;
			},
		);
		try {
			batch.resolve({});
			await taken.promise;
			const stopping = f.sources.stop();
			release.resolve();
			await stopping;
			expect(f.told).toBe(3);
			expect(f.calls).toHaveLength(2);
			expect((await f.copies()).watch?.busy).toBeUndefined();
		} finally {
			release.resolve();
			spy.mockRestore();
		}
	});

	test("untried history comes before a skipped day due again", async () => {
		const f = await fixture();
		await f.open();
		await f.idle();
		await host.sql`UPDATE web_space_sources SET skipped=${JSON.stringify({ [f.day(3)]: 0 })}::text::jsonb WHERE team_id=${f.team}`;
		await f.step();
		await f.idle();
		expect(f.calls[1]).toMatchObject({ to: f.day(4), from: f.day(10) });
		await f.drain();
		expect(f.calls.at(-1)).toMatchObject({ to: f.day(3), from: f.day(3) });
	});

	test("an isolated refusal twice is not a read and does not strand earlier dates", async () => {
		const f = await fixture();
		const sour = f.day(9);
		f.answer(async ({ from, to }) => {
			if (from <= sour && sour <= to) throw new Error("no");
			return {};
		});
		for (let i = 0; i < 10; i++) {
			await f.age(6);
			await f.open();
			await f.idle();
			await f.drain();
			if ((await f.copies()).watch?.incomplete) break;
		}
		expect(
			f.calls.filter(({ from, to }) => from === sour && to === sour),
		).toHaveLength(2);
		expect(f.calls.some(({ from }) => from === f.day(29))).toBe(true);
		const seen =
			await host.sql`SELECT 1 FROM web_space_source_asks WHERE team_id=${f.team} AND ${sour}::text::date BETWEEN first_day AND last_day`;
		expect(seen).toHaveLength(0);
		const copy = (await f.copies()).watch;
		expect(copy?.incomplete).toBe(true);
		expect(copy?.filling).toBeUndefined();
		f.answer(async () => ({}));
		await f.press();
		await f.idle();
		await f.drain();
		expect((await f.copies()).watch?.incomplete).toBe(true);
		f.advance(8 * 86_400_000);
		await f.press();
		await f.idle();
		await f.drain();
		expect((await f.copies()).watch?.incomplete).toBeUndefined();
	});

	test("a failed newest read cannot count as a refusal of an isolated day", async () => {
		const f = await fixture(3);
		const refuses = async () => {
			throw new Error("unavailable");
		};
		f.answer(async ({ to }) => (to === f.today ? {} : refuses()));
		for (let i = 0; i < 2; i++) {
			await f.press();
			await f.idle();
			await f.drain();
		}
		expect(f.calls.at(-1)).toMatchObject({ from: f.day(3), to: f.day(3) });
		f.answer(refuses);
		await f.restart();
		await f.press();
		await f.idle();
		expect(f.pauses.size).toBe(0);
		expect((await f.copies()).watch).toMatchObject({
			failed: true,
			filling: true,
		});
		expect((await f.copies()).watch?.incomplete).toBeUndefined();
		f.answer(async () => ({}));
		await f.press();
		await f.idle();
		await f.step();
		await f.idle();
		expect(f.calls.at(-1)).toMatchObject({ from: f.day(3), to: f.day(3) });
	});

	test("an archived Space never promises a fill, even when an older version opens", async () => {
		const id = await seedSpace(host.sql, {
			team: host.team,
			owner: OWNER,
			defs: [health, { ...health, pages: [] }],
		});
		await host.sql`UPDATE web_spaces SET archived_at = now() WHERE id = ${id}`;
		const data = await host.data(id);
		expect(data.version).toBe(1);
		expect(data.sources.watch?.filling).toBeUndefined();
	});

	test("an owner opening during another's call gets a turn without another open", async () => {
		const f = await fixture();
		await seedSpace(host.sql, { team: f.team, owner: OTHER, defs: [health] });
		await f.open();
		await f.idle();
		const batch = Promise.withResolvers<Awaited<ReturnType<Read>>>();
		f.answer(() => batch.promise);
		await f.step();
		await until(async () => f.calls[1]);
		await f.open(OTHER);
		batch.resolve({});
		await f.idle();
		await f.drain();
		expect(
			f.calls.filter((c) => c.ownerId === OTHER && c.to === f.today),
		).toHaveLength(1);
	});

	test("a longer selection while the last tick ends schedules another look", async () => {
		const f = await fixture();
		const entered = Promise.withResolvers<void>();
		const done = Promise.withResolvers<undefined>();
		const counts: number[] = [];
		const fills = new SourceFills(f.app, f.clock, async (_who, _id, days) => {
			counts.push(days);
			entered.resolve();
			return done.promise;
		});
		started.push(fills);
		fills.pause(f.mine, "watch", "prior");
		const last = f.step();
		await entered.promise;
		fills.choose(f.mine, "watch", {
			space: f.space,
			version: 1,
			queries: [["more", query(90)]],
		});
		fills.pause(f.mine, "watch", "prior");
		done.resolve(undefined);
		await last;
		await f.step();
		expect(counts).toEqual([30, 90]);
	});

	test("a day with no number is revisited daily through age seven, then weekly", async () => {
		const f = await fixture(30);
		await f.open();
		await f.idle();
		await f.drain();
		await f.age(25 * 60);
		await f.open();
		await f.idle();
		await f.drain();
		expect(f.calls.at(-1)).toMatchObject({ from: f.day(7), to: f.day(3) });
		await f.age(7 * 24 * 60);
		await f.open();
		await f.idle();
		await f.drain();
		expect(f.calls.at(-1)).toMatchObject({ from: f.day(29), to: f.day(3) });
	});
});
