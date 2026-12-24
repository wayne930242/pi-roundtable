import { describe, expect, test } from "bun:test";
import { evaluateStaticSpec } from "@json-render/core";
import { checkDef } from "./definition.ts";
import { rowsShown, shownOf } from "./filter.ts";
import type { Loose } from "./fixtures/bad.ts";
import { reading, readingHost } from "./fixtures/defs/every-part.ts";
import { spaceCatalog, toRender } from "./render-spec.ts";
import { sampleState } from "./sample.ts";
import type { FaultCode, QueryRow, Vals, Where } from "./types.ts";

const row = (id: string, vals: Vals): QueryRow => ({
	id,
	kind: "book",
	at: "2026-01-31T07:20:00.000Z",
	when: "1/31 07:20",
	text: id,
	value: null,
	vals,
	version: 1,
});
const rows = [
	row("emma", { title: "Emma", pages: 474, mood: "very", done: true }),
	row("dune", { title: "DUNE (part 1)", pages: 896, mood: "no", done: false }),
	row("bare", { title: "\uff24une notes" }),
];
const shown = (where: Where | Where[], ui: Vals) =>
	rowsShown(rows, [where].flat(), ui).map(({ id }) => id);
const all = ["emma", "dune", "bare"];

describe("rows left out by what was typed or chosen", () => {
	const word: Where = { f: "title", op: "has", at: "/ui/word" };
	const mood: Where = { f: "mood", op: "eq", at: "/ui/mood", any: "all" };

	test("words are found in any case and width, and are never a pattern", () => {
		expect(shown(word, { word: "dune" })).toEqual(["dune", "bare"]);
		expect(shown(word, { word: " (PART " })).toEqual(["dune"]);
		expect(shown(word, { word: ".*" })).toEqual([]);
	});

	test("nothing typed or chosen leaves nothing out", () => {
		for (const ui of [{}, { word: "" }, { word: "  " }] as Vals[])
			expect(shown(word, ui)).toEqual(all);
		expect(shown(mood, { mood: "all" })).toEqual(all);
		expect(shown({ ...word, at: "/ui/constructor" }, {})).toEqual(all);
		expect(rowsShown(rows, undefined, {})).toEqual(rows);
	});

	test("numbers go by order, and a record without one is left out", () => {
		const least: Where = { f: "pages", op: "gte", at: "/ui/n" };
		expect(shown(least, { n: 474 })).toEqual(["emma", "dune"]);
		expect(shown(least, { n: 475 })).toEqual(["dune"]);
		expect(shown({ ...least, op: "lte" }, { n: 474 })).toEqual(["emma"]);
		expect(shown(least, { n: Number.NaN })).toEqual(all);
	});

	test("a check never ticked is not ticked, and `any` turns one side off", () => {
		const done: Where = { f: "done", op: "eq", at: "/ui/done" };
		expect(shown(done, { done: false })).toEqual(["dune", "bare"]);
		expect(shown(done, { done: true })).toEqual(["emma"]);
		expect(shown({ ...done, any: false }, { done: false })).toEqual(all);
	});

	test("every condition has to hold", () => {
		expect(shown([word, mood], { word: "dune", mood: "no" })).toEqual(["dune"]);
		expect(shown([word, mood], { word: "emma", mood: "no" })).toEqual([]);
	});

	test("an element that repeats draws only the rows left", () => {
		const state = sampleState(reading);
		const drawn = (ui: Vals) => {
			const now = { ...state, ui, shown: shownOf(reading, { ...state, ui }) };
			const result = evaluateStaticSpec(toRender(reading, "now"), {
				state: now,
				catalog: spaceCatalog,
				clientFeatures: "strip",
			});
			return JSON.stringify(result).split('"elementKey":"card"').length - 1;
		};
		expect(drawn({})).toBe(14);
		// One of the samples is at the upper limit.
		expect(drawn({ least: 3000 })).toBe(1);
	});
});

describe("a `where` that cannot work is refused", () => {
	const cases: [
		string,
		FaultCode,
		string,
		(where: Loose[], els: Loose) => void,
	][] = [
		[
			"no such field",
			"unknown_field",
			"0/f",
			([word]) => {
				word.f = "author";
			},
		],
		[
			"a retired field",
			"retired",
			"0/f",
			([word]) => {
				word.f = "shelf";
			},
		],
		[
			"order on words",
			"bad_condition",
			"0/op",
			([word]) => {
				word.op = "lte";
			},
		],
		[
			"words in a number",
			"bad_condition",
			"1/op",
			([, least]) => {
				least.op = "has";
			},
		],
		[
			"a place of another type",
			"bad_condition",
			"0/at",
			([word]) => {
				word.at = "/ui/least";
			},
		],
		[
			"a place that is an answer",
			"bad_path",
			"0/at",
			([word]) => {
				word.at = "/data/newest/text";
			},
		],
		[
			"a place nothing writes",
			"unknown_path",
			"0/at",
			([word]) => {
				word.at = "/ui/words";
			},
		],
		[
			"a choice no record can have",
			"bad_condition",
			"2/at",
			([, , mood]) => {
				delete mood.any;
			},
		],
		[
			"an `any` that is never chosen",
			"bad_condition",
			"2/any",
			([, , mood], els) => {
				mood.any = "all";
				els.mood.props.choices = ["no", "very"];
			},
		],
		[
			"an operator of queries",
			"wrong_type",
			"0/op",
			([word]) => {
				word.op = "gt";
			},
		],
		[
			"seven conditions",
			"too_many",
			"",
			(where) => {
				where.push(where[0], where[0], where[0], where[0]);
			},
		],
	];
	for (const [name, code, path, change] of cases)
		test(`${code}: ${name}`, () => {
			const def: Loose = structuredClone(reading);
			const { els } = def.pages[0];
			change(els.grid.repeat.where, els);
			const checked = checkDef(def, undefined, readingHost);
			const at = `/pages/0/els/grid/repeat/where${path && `/${path}`}`;
			expect(
				checked.ok || checked.faults.map((fault) => [fault.code, fault.path]),
			).toEqual([[code, at]]);
		});

	test("a table's rows all come from kinds with the field", () => {
		const def: Loose = structuredClone(reading);
		def.kinds.push({
			id: "film",
			name: "Film",
			show: "{title}",
			fields: [{ id: "title", name: "Title", type: "text" }],
		});
		def.queries.films = { from: "film", pick: "rows" };
		def.pages[0].els.table.props.queries.push("films");
		const checked = checkDef(def, undefined, readingHost);
		expect(
			checked.ok || checked.faults.map((fault) => [fault.code, fault.path]),
		).toEqual([["unknown_field", "/pages/0/els/table/props/where/0/f"]]);
	});
});
