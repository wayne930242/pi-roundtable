import { expect, test } from "bun:test";
import { checkDef } from "./definition.ts";
import { sharedView } from "./shared-view.ts";
import type { Cond, El, SpaceDef, VisibleWhen, Where } from "./types.ts";

const tick = "/data/t/row/done";
const amount = "/data/t/row/much";
const mood = "/data/t/row/mood";
const word = "/ui/word";
const threshold = "/ui/threshold";
const toggle: El = { type: "Toggle", props: { label: "Done", at: "/ui/on" } };
const text: El = { type: "TextField", props: { label: "Word", at: word } };
const number: El = {
	type: "NumberField",
	props: { label: "Limit", at: threshold, min: 1, max: 5 },
};
const choice: El = {
	type: "Choice",
	props: { label: "Mood", at: word, choices: ["all", "good"] },
};
const line: El = {
	type: "Text",
	props: { text: { $state: "/data/t/row/how" } },
};
interface Case {
	controls?: El[];
	when?: VisibleWhen[];
	where?: Where[];
	all?: Cond[];
	any?: Cond[];
}
/** Every line is the only reader of how. Test the answer as well as its definition. */
function shown({ controls = [], when = [], where, all, any }: Case = {}) {
	const els: Record<string, El> = { line };
	const main = controls.map((el, i) => {
		const id = `f${i}`;
		els[id] = el;
		return id;
	});
	let child = "line";
	for (const [i, visible] of when.entries()) {
		const id = `box${i}`;
		els[id] = { type: "Stack", props: {}, children: [child], visible };
		child = id;
	}
	els.rows = {
		type: "Stack",
		props: {},
		children: [child],
		repeat: { query: "t", ...(where && { where }) },
	};
	const def: SpaceDef = {
		v: 1,
		kinds: [
			{
				id: "n",
				name: "Note",
				show: "{how}",
				fields: [
					{ id: "how", name: "How", type: "text" },
					{ id: "done", name: "Done", type: "check", optional: true },
					{
						id: "much",
						name: "Much",
						type: "number",
						min: 0,
						max: 10,
						optional: true,
					},
					{
						id: "mood",
						name: "Mood",
						type: "choice",
						choices: ["good", "bad"],
						optional: true,
					},
				],
			},
		],
		queries: {
			t: {
				from: "n",
				pick: "rows",
				limit: 9,
				...(all && { all }),
				...(any && { any }),
			},
			last: { from: "n", pick: "last" },
			sum: { from: "n", pick: "sum", of: "much" },
		},
		pages: [{ id: "p", name: "P", main: [...main, "rows"], side: [], els }],
	};
	const ok = checkDef(def, undefined, { runner: false });
	expect(ok.ok ? [] : ok.faults).toEqual([]);
	const view = sharedView(def);
	const answer = view.tell("t", {
		name: "",
		value: null,
		when: "",
		at: null,
		text: "",
		rows: [
			{
				id: "r",
				kind: "n",
				at: "",
				when: "",
				version: 1,
				text: "",
				value: null,
				vals: { how: "PRIVATE" },
			},
		],
	});
	const left = view.def.pages[0]?.els;
	expect(JSON.stringify(answer).includes("PRIVATE")).toBe(!!left?.line);
	return left;
}
const opens = (one: Case) => !!shown(one)?.line;

test("a query for unticked rows rejects ticks but keeps missing checks, unlike a visible equality", () => {
	for (const op of ["eq", "ne"] as const) {
		const all = [{ f: "done", op, v: op === "ne" }];
		expect(opens({ all, when: [{ $state: tick, eq: true }] })).toBe(false);
		expect(opens({ all, when: [{ $state: tick, ne: false }] })).toBe(true);
		expect(opens({ all, when: [{ $state: tick, eq: false }] })).toBe(true);
		expect(
			opens({
				all: [{ f: "done", op, v: op === "eq" }],
				when: [{ $state: tick, ne: true }],
			}),
		).toBe(false);
	}
});
test("the sole alternative is mandatory; of two alternatives either can open the line", () => {
	const good: Cond = { f: "mood", op: "eq", v: "good" };
	const when: VisibleWhen[] = [{ $state: mood, eq: "bad" }];
	expect(opens({ any: [good], when })).toBe(false);
	expect(opens({ any: [good, { ...good, v: "bad" }], when })).toBe(true);
	expect(opens({ all: [good], any: [{ ...good, v: "bad" }] })).toBe(false);
});
test("ne in the query needs a written value, ne on the page does not", () => {
	const when: VisibleWhen[] = [
		{ $state: mood, ne: "bad" },
		{ $state: mood, ne: "good" },
	];
	expect(opens({ when })).toBe(true);
	expect(opens({ when, all: [{ f: "mood", op: "ne", v: "bad" }] })).toBe(false);
});
test("field limits constrain a row and the number it gives, but not a sum", () => {
	for (const $state of [
		amount,
		"/data/t/row/value",
		"/data/last/value",
	] as const) {
		expect(opens({ when: [{ $state, gt: 10 }] })).toBe(false);
		expect(opens({ when: [{ $state, eq: 10 }] })).toBe(true);
	}
	expect(opens({ when: [{ $state: "/data/sum/value", gt: 10 }] })).toBe(true);
});
test("a false filter admits an unwritten check even where a visible false would not", () => {
	expect(
		opens({
			controls: [toggle],
			where: [{ at: "/ui/on", f: "done", op: "eq" }],
			when: [
				{ $state: "/ui/on", eq: false },
				{ $state: tick, ne: false },
			],
		}),
	).toBe(true);
});
test("two filters need one and the same row value", () => {
	expect(
		opens({
			controls: [
				number,
				{ ...number, props: { ...number.props, at: "/ui/other" } },
			],
			where: [
				{ at: threshold, f: "much", op: "gte" },
				{ at: "/ui/other", f: "much", op: "lte" },
			],
			when: [
				{ $state: threshold, eq: 4 },
				{ $state: "/ui/other", eq: 2 },
			],
		}),
	).toBe(false);
});
for (const field of [choice, text])
	test(`the any word in a ${field.type} leaves every row in`, () => {
		const left = shown({
			controls: [field],
			where: [{ at: word, f: "mood", op: "eq", any: "all" }],
			when: [
				{ $state: word, eq: "all" },
				{ $state: mood, eq: "bad" },
			],
		});
		expect(left?.line).toBeDefined();
	});
test("has tests the exact word with case and width folded", () => {
	for (const [eq, fits] of [
		["ＯＯ", true],
		["odd", false],
	] as const)
		expect(
			opens({
				controls: [text],
				where: [{ at: word, f: "mood", op: "has" }],
				when: [
					{ $state: word, eq },
					{ $state: mood, eq: "good" },
				],
			}),
		).toBe(fits);
});
test("lte can use the greatest threshold, and advances past an excluded bound", () => {
	const where: Where[] = [{ at: threshold, f: "much", op: "lte" }];
	const when: VisibleWhen[] = [
		{ $state: threshold, gt: 0 },
		{ $state: amount, eq: 4 },
	];
	expect(opens({ controls: [number], where, when })).toBe(true);
	expect(
		opens({
			controls: [number],
			where,
			when: [...when, { $state: threshold, ne: 5 }],
		}),
	).toBe(true);
});
test("an exclusive bound admits the very next representable value", () => {
	for (const [lt, fits] of [
		[1.0000000000000002, false],
		[1.0000000000000004, true],
	] as const)
		expect(
			opens({
				when: [
					{ $state: amount, gt: 1 },
					{ $state: amount, lt },
				],
			}),
		).toBe(fits);
});
test("a choice read only by an owner's filter goes with that filter", () => {
	const els = shown({
		controls: [
			choice,
			{
				type: "Table",
				props: {
					queries: ["t"],
					columns: ["when"],
					where: [{ at: word, f: "mood", op: "eq", any: "all" }],
				},
				visible: { $state: "/me/owner", eq: true },
			},
		],
	});
	expect(els?.f0).toBeUndefined();
});
