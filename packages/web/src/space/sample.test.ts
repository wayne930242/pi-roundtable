import { describe, expect, test } from "bun:test";
import { digitsOf, holds, numberText, recordText } from "./answers.ts";
import { reading } from "./fixtures/defs/every-part.ts";
import { sampleAnswers, sampleOf } from "./sample.ts";
import type { Cond, Kind, SpaceDef, Vals } from "./types.ts";

const book = reading.kinds[0] as Kind;

describe("sampleOf", () => {
	const rows = sampleOf(book);

	test("is the same every time", () => {
		expect(sampleOf(book)).toEqual(rows);
		expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
	});

	test("holds both limits, a long Chinese text and a record of required fields alone", () => {
		const pages = rows.flatMap((row) => row.vals.pages ?? []) as number[];
		expect(Math.min(...pages)).toBe(1);
		expect(Math.max(...pages)).toBe(3000);
		expect(
			rows.some((row) => /[\u4e00-\u9fff]{40}/.test(`${row.vals.title}`)),
		).toBe(true);
		expect(rows.some((row) => Object.keys(row.vals).join() === "title")).toBe(
			true,
		);
	});

	test("gives each field a value it takes, and a retired one none", () => {
		for (const { vals } of rows) {
			expect(vals).not.toHaveProperty("shelf");
			if (vals.minutes !== undefined) expect(Number(vals.minutes) % 5).toBe(0);
			if (vals.mood !== undefined)
				expect(["no", "somewhat", "very"]).toContain(`${vals.mood}`);
		}
	});

	test("keeps to a fine step without the rounding of floats", () => {
		const kind: Kind = {
			id: "kg",
			name: "Weight",
			show: "{kg}",
			fields: [
				{
					id: "kg",
					name: "Weight",
					type: "number",
					min: 20,
					max: 300,
					step: 0.1,
				},
			],
		};
		for (const { vals } of sampleOf(kind, { count: 60 }))
			expect(`${vals.kg}`).toMatch(/^\d+(\.\d)?$/);
	});

	test("ends at the time it is given", () => {
		const until = new Date("2026-05-05T10:00:00.000Z");
		expect(sampleOf(book, { until })[0]?.at).toBe(until.toISOString());
	});
});

describe("answers", () => {
	const answers = sampleAnswers(reading);

	test("have the names and units of what they were asked", () => {
		expect(answers.liked?.name).toBe("Liked");
		expect(answers.newest?.name).toBe("Book");
		expect(answers.turned?.name).toBe("Pages");
		expect(answers.longest).toMatchObject({
			name: "Time spent",
			as: "minutes",
		});
		const { counter } = {
			counter: { name: "Counter", series: { pages: { name: "Turned" } } },
		};
		expect(sampleAnswers(reading, { sources: { counter } }).counted?.name).toBe(
			"Turned",
		);
	});

	test("hold rows for rows and one value for the rest", () => {
		expect(answers.liked?.rows.every((row) => row.vals.mood === "very")).toBe(
			true,
		);
		expect(answers.weeks?.rows.map((row) => row.at)).toEqual(
			(answers.weeks?.rows.map((row) => row.at) ?? []).toSorted(),
		);
		expect(answers.newest?.rows).toEqual([]);
		expect(answers.newest?.text).toBe(
			recordText(book, sampleOf(book)[0]?.vals ?? {}),
		);
	});

	test("without records say so", () => {
		const none = sampleAnswers(reading, { empty: true });
		expect(none.unread).toMatchObject({ value: 0, text: "0", at: null });
		expect(none.longest).toMatchObject({ value: null, text: "—", when: "" });
		expect(none.books?.rows).toEqual([]);
	});

	test("an older record reads under a newer kind", () => {
		expect(recordText(book, { title: "Emma" })).toBe("Emma (—)");
		expect(recordText(book, { title: "Emma", pages: 1200, gone: 1 })).toBe(
			"Emma (1,200)",
		);
		// A place called like something every object has is empty, not that thing.
		expect(holds({ f: "constructor", op: "ne", v: 1 }, {})).toBe(false);
	});

	test("numbers read as their field says", () => {
		expect(numberText(408, { as: "minutes" })).toBe("6 h 48 min");
		expect(numberText(0, { as: "minutes" })).toBe("0 min");
		expect(numberText(-61, { as: "minutes" })).toBe("-1 h 1 min");
		expect(numberText(51.2499, { digits: 1 })).toBe("51.2");
		expect(numberText(71.8)).toBe("71.8");
		expect(digitsOf({ id: "a", name: "A", type: "number", step: 0.25 })).toBe(
			2,
		);
		expect(digitsOf({ id: "a", name: "A", type: "number", step: 10 })).toBe(0);
	});

	test("a filter on a definition of its own", () => {
		const def: SpaceDef = {
			...reading,
			queries: {
				few: {
					from: "book",
					all: [{ f: "pages", op: "lt", v: 2 }],
					pick: "count",
				},
			},
		};
		expect(sampleAnswers(def).few?.value).toBe(1);
	});

	test("`onDays` keeps the days on which the sample of the other one holds", () => {
		const from = { from: "source:counter.pages", pick: "rows" } as const;
		const on = (all: Cond[]) =>
			sampleAnswers({
				...reading,
				queries: { some: { ...from, onDays: { from: "book", all } } },
			}).some?.rows.map((row) => row.id);
		const days = (test: (vals: Vals) => boolean) =>
			sampleOf(book)
				.filter(({ vals }) => test(vals))
				.map(({ at }) => at.slice(0, 10));
		expect(on([{ f: "pages", op: "lt", v: 2 }])).toEqual(
			days(({ pages }) => pages === 1),
		);
		expect(on([{ f: "title", op: "ne", v: "none" }])).toHaveLength(14);
		expect(on([{ f: "title", op: "eq", v: "none" }])).toEqual([]);
	});

	test("a number of days is counted back from the newest one, whatever is left out of them", () => {
		const books = sampleOf(book);
		const some = (days: number) =>
			sampleAnswers({
				...reading,
				queries: {
					some: {
						from: "book",
						all: [{ f: "title", op: "ne", v: `${books[0]?.vals.title}` }],
						days,
						pick: "rows",
					},
				},
			}).some?.rows.map((row) => row.id);
		expect(some(1)).toEqual([]);
		expect(
			some(3)?.every((id) => books.slice(1, 3).some((b) => b.id === id)),
		).toBe(true);
	});
});
