import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { type SpaceHost, spaceHost } from "../testing/space-host.ts";
import {
	type SeedRecord,
	sampleRecords,
	seedRecords,
	seedSeries,
	seedSources,
	seedSpace,
} from "../testing/space-seed.ts";
import { holds } from "./answers.ts";
import { health, healthHost } from "./example/health.ts";
import { reading, readingHost } from "./fixtures/defs/every-part.ts";
import { answerQuery, type Reading } from "./query.ts";
import { sampleAnswers } from "./sample.ts";
import type {
	Cond,
	Kind,
	Query,
	QueryAnswer,
	SourceInfo,
	SpaceDef,
	Vals,
} from "./types.ts";
import { wordsOf } from "./words.ts";

const until = new Date("2026-01-31T07:20:00.000Z");
const owner = "query-owner";

describeDb("the answers of a Space", () => {
	let host: SpaceHost;
	beforeAll(async () => {
		host = await spaceHost();
	}, 30_000);
	afterAll(async () => host?.stop());

	/** A Space of its own, with what it reads. */
	async function made(
		def: SpaceDef,
		records: readonly SeedRecord[],
		sources: Readonly<Record<string, SourceInfo>> = {},
		more: Partial<Reading> = {},
	) {
		const sql = host.sql;
		const team = crypto.randomUUID() as string;
		const space = await seedSpace(sql, { team, owner, defs: [def] });
		const ids = await seedRecords(sql, { team, owner, space }, records);
		const at: Reading = {
			team,
			owner,
			space,
			now: until,
			zone: "UTC",
			sources,
			words: {},
			...more,
		};
		return {
			sql,
			team,
			ids,
			ask: (query: Query, over: Partial<Reading> = {}) =>
				answerQuery(sql, { ...at, ...over }, def, query),
		};
	}

	for (const [name, def, { sources = {} }] of [
		["the example", health, healthHost],
		["every kind of query", reading, readingHost],
	] as const)
		test(`are those of the samples, on the same records: ${name}`, async () => {
			for (const count of [0, 14, 40]) {
				const empty = count === 0;
				const space = await made(
					def,
					empty ? [] : sampleRecords(def, { count, until }),
					sources,
				);
				if (!empty)
					await seedSources(space.sql, { team: space.team, owner }, sources, {
						count,
						until,
					});
				const sample = sampleAnswers(def, { count, until, sources, empty });
				for (const [id, query] of Object.entries(def.queries)) {
					const { value, ...answer } = await space.ask(query);
					const { value: expected, ...rest } = sample[id] as QueryAnswer;
					expect({ id, ...answer }).toEqual({ id, ...rest });
					if (value === null || expected === null)
						expect([id, value]).toEqual([id, expected]);
					else expect(value).toBeCloseTo(expected, 9);
				}
			}
		}, 30_000);

	const thing: Kind = {
		id: "thing",
		name: "Thing",
		show: "{n}",
		fields: [
			{ id: "n", name: "Number", type: "number", optional: true },
			{ id: "t", name: "Text", type: "text", optional: true },
			{ id: "c", name: "Check", type: "check", optional: true },
			{ id: "constructor", name: "Odd", type: "number", optional: true },
		],
	};
	const things: SpaceDef = { v: 1, kinds: [thing], queries: {}, pages: [] };
	const at = (minute: number) =>
		new Date(until.getTime() - minute * 60_000).toISOString();
	const VALUES: Vals[] = [
		{},
		{ n: 0 },
		{ n: -1.5 },
		{ n: 0.1 },
		{ n: 0.30000000000000004 },
		{ n: 1e12 },
		{ n: 10, t: "10", c: true },
		{ n: 9, t: "9", c: false },
		{ t: "" },
		{ t: "it's; DROP TABLE web_spaces --" },
		{ t: "true" },
		{ c: true },
		{ c: false },
		// An older version may have kept another type under the same name.
		{ n: "10" as never, t: 10 as never, c: "true" as never },
	];
	const CONDS: Cond[] = [
		...([0, 0.1, 0.3, 10, -1.5, 1e12] as const).flatMap((v) =>
			(["eq", "ne", "gt", "gte", "lt", "lte"] as const).map(
				(op): Cond => ({ f: "n", op, v }),
			),
		),
		...["10", "true", "it's; DROP TABLE web_spaces --", "nothing"].flatMap(
			(v) => (["eq", "ne"] as const).map((op): Cond => ({ f: "t", op, v })),
		),
		...[true, false].flatMap((v) =>
			(["eq", "ne"] as const).map((op): Cond => ({ f: "c", op, v })),
		),
		{ f: "constructor", op: "ne", v: 1 },
		{ f: "n') OR ('1", op: "ne", v: 1 },
		{ f: "t", op: "gt", v: 1 },
	];

	test("count a record exactly where `holds` does", async () => {
		const { ask, ids } = await made(
			things,
			VALUES.map((vals, index) => ({ kind: "thing", at: at(index), vals })),
		);
		const kept = async (query: Partial<Query>) =>
			(await ask({ from: "thing", pick: "rows", ...query })).rows.map(
				({ id }) => id,
			);
		const where = (test: (vals: Vals) => boolean) =>
			ids.filter((_, index) => test(VALUES[index] as Vals));
		for (const cond of CONDS)
			expect([cond, await kept({ all: [cond] })]).toEqual([
				cond,
				where((vals) => holds(cond, vals)),
			]);
		for (const [index, a] of CONDS.entries()) {
			const b = CONDS[(index * 7 + 3) % CONDS.length] as Cond;
			const c = CONDS[(index * 5 + 1) % CONDS.length] as Cond;
			expect(await kept({ all: [c], any: [a, b] })).toEqual(
				where((vals) => holds(c, vals) && (holds(a, vals) || holds(b, vals))),
			);
		}
	}, 30_000);

	test("days are the host's own, today the last of them", async () => {
		const zone = "Asia/Taipei";
		const { ask } = await made(
			things,
			[
				// Midnight in Taipei is 16:00 UTC.
				{ kind: "thing", at: "2026-01-29T15:59:59.999Z", vals: { n: 1 } },
				{ kind: "thing", at: "2026-01-29T16:00:00.000Z", vals: { n: 2 } },
				{ kind: "thing", at: "2026-01-31T15:59:59.999Z", vals: { n: 4 } },
				{ kind: "thing", at: "2026-01-31T16:00:00.000Z", vals: { n: 8 } },
			],
			{},
			{ zone },
		);
		const sum = async (days?: number, more: Partial<Reading> = {}) =>
			(
				await ask(
					{ from: "thing", pick: "sum", of: "n", ...(days && { days }) },
					more,
				)
			).value;
		expect(await sum(1)).toBe(4);
		expect(await sum(2)).toBe(6);
		expect(await sum(3)).toBe(7);
		expect(await sum(366)).toBe(7);
		// Without a number of days a time to come counts as well.
		expect(await sum()).toBe(15);
		expect(await sum(2, { zone: "UTC" })).toBe(12);
		const newest = await ask({ from: "thing", pick: "last" });
		expect(newest).toMatchObject({
			at: "2026-01-31T16:00:00.000Z",
			when: "2/1 00:00",
			text: "8",
		});
	});

	test("`onDays` keeps the days on which the other one holds, in the host's zone", async () => {
		const def: SpaceDef = {
			...things,
			kinds: [thing, { ...thing, id: "other" }],
		};
		const { ask, sql, team } = await made(
			def,
			[
				{ kind: "thing", at: "2026-01-30T17:00:00Z", vals: { n: 1 } },
				{ kind: "thing", at: "2026-01-30T15:00:00Z", vals: { n: 2 } },
				{ kind: "other", at: "2026-01-31T02:00:00Z", vals: { n: 5 } },
				{ kind: "other", at: "2026-01-31T03:00:00Z", vals: { n: 1 } },
				{ kind: "other", at: "2026-01-30T02:00:00Z", vals: { n: 1 } },
			],
			{ watch: { name: "Watch", series: { sleep: { name: "Sleep" } } } },
			{ zone: "Asia/Taipei" },
		);
		await seedSeries(sql, { team, owner }, "source:watch.sleep", [
			{ day: "2026-01-30", value: 380 },
			{ day: "2026-01-31", value: 420 },
		]);
		const sum = async (onDays: Query["onDays"]) =>
			(
				await ask({
					from: "thing",
					pick: "sum",
					of: "n",
					...(onDays && { onDays }),
				})
			).value;
		expect(
			await sum({ from: "other", all: [{ f: "n", op: "gt", v: 3 }] }),
		).toBe(1);
		expect(
			await sum({
				from: "source:watch.sleep",
				all: [{ f: "value", op: "lt", v: 390 }],
			}),
		).toBe(2);
		const nights = await ask({
			from: "source:watch.sleep",
			onDays: { from: "other", all: [{ f: "n", op: "gt", v: 3 }] },
			pick: "rows",
		});
		expect(nights.rows.map((row) => row.id)).toEqual(["2026-01-31"]);
	});

	test("daily totals use local calendar days over DST, before the day limit, and follow edits", async () => {
		const record = (at: string, n: number) => ({
			kind: "thing",
			at,
			vals: { n },
		});
		const { ask, sql, ids } = await made(
			things,
			[
				record("2026-03-08T05:00:00Z", 10),
				record("2026-03-08T06:00:00Z", 20),
				record("2026-03-09T03:59:59Z", 15),
				record("2026-03-09T04:00:00Z", 100),
				{ ...record("2026-03-07T11:00:00Z", 55), gone: true },
				record("2026-03-11T04:00:00Z", 60),
			],
			{},
			{ zone: "America/New_York", now: new Date("2026-03-10T18:00:00Z") },
		);
		const read = (
			daily: NonNullable<Query["daily"]>,
			extra: Partial<Query> = {},
		) =>
			ask({
				from: "thing",
				pick: "rows",
				days: 4,
				daily,
				...(daily !== "count" && { of: "n" }),
				order: "old",
				...extra,
			});
		for (const [daily, expected] of [
			["sum", [null, 45, 100, 0]],
			["count", [null, 3, 1, 0]],
			["avg", [null, 15, 100, null]],
			["last", [null, 15, 100, null]],
			["min", [null, 10, 100, null]],
			["max", [null, 20, 100, null]],
		] as const) {
			const answer = await read(daily);
			expect(answer.rows.map((r) => r.value)).toEqual([...expected]);
			expect(answer.rows[1]).toMatchObject({
				id: "2026-03-08",
				at: "2026-03-08",
				when: "3/8",
				kind: null,
				version: null,
			});
			expect(answer.value).toBe(expected.at(-1) ?? null);
		}
		expect((await read("sum", { days: 1 })).value).toBe(0);
		expect((await read("sum", { limit: 2 })).rows.map((r) => r.value)).toEqual([
			100, 0,
		]);
		expect(
			(await read("count", { all: [{ f: "n", op: "gt", v: 100 }] })).value,
		).toBeNull();
		await sql`UPDATE web_space_records SET at = '2026-03-10T12:00:00Z' WHERE id = ${ids[0]}`;
		expect((await read("sum")).rows.map((r) => r.value)).toEqual([
			null,
			35,
			100,
			10,
		]);
	});

	test("daily filters apply before grouping, including the first day and records past 400", async () => {
		const { ask } = await made(things, [
			...Array.from({ length: 401 }, (_, index) => ({
				kind: "thing",
				at: at(index),
				vals: { n: 1 },
			})),
			{ kind: "thing", at: at(1440), vals: { n: 80 } },
			{ kind: "thing", at: at(2880), vals: { n: 1 } },
		]);
		const result = await ask({
			from: "thing",
			pick: "rows",
			days: 3,
			daily: "sum",
			of: "n",
			any: [{ f: "n", op: "lt", v: 50 }],
			onDays: { from: "thing", all: [{ f: "n", op: "gte", v: 1 }] },
		});
		expect(result.rows.map((r) => r.value)).toEqual([401, 0, 1]);
		expect(result.rows[0]?.vals).toEqual({ value: 401 });
	});

	test("rows stop at their limit with the newest kept, also when the oldest come first", async () => {
		const { ask } = await made(
			things,
			Array.from({ length: 401 }, (_, index) => ({
				kind: "thing",
				at: at(index),
				vals: { n: index },
			})),
		);
		const numbers = async (query: Partial<Query>) =>
			(await ask({ from: "thing", pick: "rows", ...query })).rows.map(
				(row) => row.value,
			);
		const all = await numbers({});
		expect([all.length, all[0], all.at(-1)]).toEqual([400, 0, 399]);
		expect(await numbers({ limit: 1 })).toEqual([0]);
		expect(await numbers({ limit: 3, order: "old" })).toEqual([2, 1, 0]);
		expect((await ask({ from: "thing", pick: "count" })).value).toBe(401);
	});

	test("a row tells who else wrote it and holds the fields in use alone", async () => {
		const def: SpaceDef = {
			...things,
			kinds: [
				{
					...thing,
					fields: thing.fields.map((field) =>
						field.id === "t" ? { ...field, retired: true as const } : field,
					),
				},
			],
		};
		const { ask } = await made(def, [
			{
				kind: "thing",
				at: at(0),
				vals: { n: 1, t: "kept", gone_long_ago: 2 },
				by: { id: "someone", name: "Lin" },
			},
			{ kind: "thing", at: at(1), vals: { n: 2 } },
			{ kind: "thing", at: at(2), vals: { n: 3 }, gone: true },
		]);
		const { rows } = await ask({ from: "thing", pick: "rows" });
		expect(rows.map(({ by, vals }) => ({ by, vals }))).toEqual([
			{ by: "Lin", vals: { n: 1 } },
			{ by: undefined, vals: { n: 2 } },
		]);
	});

	test("minutes read in the words of the reader", async () => {
		const { ask, sql, team } = await made(things, [], {
			watch: {
				name: "Watch",
				series: { sleep: { name: "Sleep", as: "minutes" } },
			},
		});
		await seedSeries(sql, { team, owner }, "source:watch.sleep", [
			{ day: "2026-01-31", value: 408 },
		]);
		const last = { from: "source:watch.sleep", pick: "last" } as const;
		expect((await ask(last)).text).toBe("6 h 48 min");
		expect(
			await ask(last, { words: wordsOf({ locale: "zh-TW" }) }),
		).toMatchObject({
			name: "Sleep",
			as: "minutes",
			value: 408,
			text: "6 \u5c0f\u6642 48 \u5206",
			at: "2026-01-31",
			when: "1/31",
		});
	});
});
