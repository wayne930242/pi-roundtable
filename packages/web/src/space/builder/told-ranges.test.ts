import { expect, test } from "bun:test";
import { message } from "../../features.ts";
import { world } from "../../testing/builder-told.ts";
import type { Query, SpaceDef } from "../types.ts";
import { addressed, comparedWith } from "./disclosure.ts";

function diary(...tables: [string, Partial<Query>][]): SpaceDef {
	const def: SpaceDef = {
		v: 1,
		kinds: [
			{
				id: "log",
				name: "Diary",
				show: "{title}",
				fields: [
					{ id: "title", name: "Title", type: "text" },
					{ id: "note", name: "Note", type: "text", optional: true },
					{ id: "mood", name: "Mood", type: "number", optional: true },
				],
			},
		],
		queries: {},
		pages: [
			{
				id: "p",
				name: "P",
				main: ["hello"],
				side: [],
				els: {
					hello: { type: "Text", props: { text: "Hello" } },
				},
			},
		],
	};
	const page = def.pages[0]!;
	for (const [i, [field, query]] of tables.entries()) {
		const id = `q${i}`;
		def.queries[id] = { from: "log", pick: "rows", ...query };
		page.main.push(`table${i}`);
		page.els[`table${i}`] = {
			type: "Table",
			props: { queries: [id], columns: [field] },
		};
	}
	return def;
}

const good: Partial<Query> = { all: [{ f: "mood", op: "gt", v: 3 }] };
for (const locale of ["en", "zh-TW"]) {
	const zh = locale === "zh-TW";
	const say = (s: string) => message({ locale }, s);
	const lines = (next: SpaceDef, live = diary()) =>
		addressed(comparedWith(live, world, say, locale)(next), ["Ann"]);
	const allNotes = zh
		? "Ann\u4e5f\u6703\u770b\u5230：Diary（Note） · \u4e0d\u9650\u65e5\u671f"
		: "Ann will also see: Diary (Note) · all dates";
	test(`${locale}: a week's filtered titles do not narrow all notes`, () => {
		const mixed = diary(["title", { days: 7, ...good }], ["note", {}]);
		expect(lines(mixed)).toEqual([
			zh
				? "Ann\u4e5f\u6703\u770b\u5230：Diary（Title） · \u5f80\u524d\u770b 7 \u5929 · \u4f9dMood\u7be9\u9078"
				: "Ann will also see: Diary (Title) · up to 7 days back · filtered by Mood",
			allNotes,
		]);
	});
	test(`${locale}: even a single new field in an existing undated reading says all dates`, () => {
		expect(lines(diary(["note", {}]))).toEqual([allNotes]);
		expect(
			lines(diary(["title", {}], ["note", {}]), diary(["title", {}])),
		).toEqual([allNotes]);
	});
	const stricter: Partial<Query> = { all: [{ f: "mood", op: "gt", v: 4 }] };
	test(`${locale}: identical lines appear once but both filters count toward confirmation`, () => {
		const compare = comparedWith(diary(), world, say, locale);
		const marks = (next: SpaceDef) => {
			const facts: unknown[] = [];
			compare(next, (fact) => facts.push(fact));
			return facts;
		};
		const first = diary(["note", good]);
		const second = diary(["note", stricter]);
		const both = diary(["note", good], ["note", stricter]);
		expect(marks(first)).not.toEqual(marks(second));
		expect(marks(both)).toEqual([...marks(first), ...marks(second)]);
		expect(lines(first)).toHaveLength(1);
		expect(lines(both)).toEqual(lines(first));
	});
	test(`${locale}: days, filters and row caps separate readings independently`, () => {
		for (const [first, other] of [
			[{}, { days: 7 }],
			[{}, good],
			[good, stricter],
		] as const)
			expect(lines(diary(["title", first], ["note", other]))).toHaveLength(2);
		const split = lines(
			diary(["title", { limit: 2 }], ["note", { limit: 30 }]),
		);
		expect(split).toHaveLength(2);
		expect(split[0]).toContain(
			zh ? "\u6700\u591a 2 \u7b46" : "up to 2 records",
		);
		expect(split[1]).toContain(
			zh ? "\u6700\u591a 30 \u7b46" : "up to 30 records",
		);
		expect(lines(diary(["title", good], ["note", good]))).toHaveLength(1);
	});
}
