// What stands behind a condition on the pages: someone a Space is shared with gets it only where a
// control of hers brings it up.
import { describe, expect, test } from "bun:test";
import { randomSpace, seeded, walked } from "../testing/random-space.ts";
import { checkDef } from "./definition.ts";
import { sharedView } from "./shared-view.ts";
import type { El, Id, Literal, SpaceDef, VisibleWhen } from "./types.ts";

const space = (els: Record<Id, El>, main: Id[]): SpaceDef => ({
	v: 1,
	kinds: [
		{
			id: "note",
			name: "Note",
			show: "{what}",
			fields: [{ id: "what", name: "What", type: "text" }],
		},
		{
			id: "walk",
			name: "Walk",
			show: "{km}",
			fields: [{ id: "km", name: "Far", type: "number" }],
		},
	],
	queries: {
		all: { from: "note", pick: "rows" },
		walks: { from: "walk", pick: "rows" },
		some: { from: "note", pick: "count" },
	},
	pages: [{ id: "p", name: "P", side: [], main, els }],
});
const mine = { visible: { $state: "/me/owner", eq: true } } as const;
const at = (place: string, compare: object = { eq: true }) => ({
	visible: { $state: `/ui/${place}`, ...compare } as VisibleWhen,
});
const sets = (place: string, to: Literal, more: Partial<El> = {}): El => ({
	type: "Button",
	props: { about: "More of it", label: "Show" },
	on: { press: { do: "set", at: `/ui/${place}`, to } },
	...more,
});
const holds = (children: Id[], more: Partial<El> = {}): El => ({
	type: "Section",
	props: { title: "Part" },
	children,
	...more,
});
const list = (more: Partial<El> = {}, query = "all"): El => ({
	type: "Table",
	props: { queries: [query], columns: ["when", "text"] },
	...more,
});
const form = (more: Partial<El> = {}, kinds = ["note"]): El => ({
	type: "Entry",
	props: { title: "Add", kinds },
	...more,
});
const turn = (place: string, more: Partial<El> = {}): El => ({
	type: "Toggle",
	props: { label: "Show", at: `/ui/${place}` },
	...more,
});
const one = (place: string, choices: string[], more: Partial<El> = {}): El => ({
	type: "Choice",
	props: { label: "Which", at: `/ui/${place}`, choices },
	...more,
});

/** Every Space here is one that could go live. */
function fits(def: SpaceDef): SpaceDef {
	const checked = checkDef(def, undefined, { runner: false });
	expect(checked.ok ? [] : checked.faults).toEqual([]);
	return def;
}
/** The elements left for her, with the queries and kinds that come with them. */
function hers(els: Record<Id, El>, main = Object.keys(els)) {
	const def = fits(space(els, main));
	const { def: left, offers } = sharedView(def);
	return {
		els: Object.keys(left.pages[0]?.els ?? {}).toSorted(),
		queries: Object.keys(left.queries).toSorted(),
		kinds: left.kinds.map(({ id }) => id),
		offers: [...offers],
	};
}
const NOTHING = { els: [], queries: [], kinds: [], offers: [] };

describe("what no control of hers brings up is not sent", () => {
	test("with an opener for the owner alone, whatever kind of control it is and wherever it stands", () => {
		for (const opener of [
			sets("more", true, mine),
			turn("more", mine),
		] as const)
			expect(hers({ opener, list: list(at("more")) })).toEqual(NOTHING);
		expect(
			hers(
				{
					box: holds(["opener"], mine),
					opener: turn("more"),
					list: list(at("more")),
				},
				["box", "list"],
			),
		).toEqual(NOTHING);
		// Each opens the next one, and the first is not hers.
		expect(
			hers({
				first: sets("a", true, mine),
				second: sets("b", true, at("a")),
				third: turn("c", at("b")),
				list: list(at("c")),
			}),
		).toEqual(NOTHING);
	});

	test("nor a form behind one, with the right to add that kind", () => {
		expect(
			hers(
				{
					opener: sets("more", true, mine),
					box: holds(["note", "walk"], at("more")),
					note: form(),
					walk: form({}, ["walk"]),
					here: form({}, ["walk"]),
				},
				["opener", "box", "here"],
			),
		).toEqual({
			els: ["here"],
			queries: [],
			kinds: ["walk"],
			offers: ["walk"],
		});
	});

	test("where what is left sets another value, or opens itself and nothing else", () => {
		expect(
			hers({
				opener: sets("more", true, mine),
				less: sets("more", false),
				list: list(at("more")),
			}),
		).toEqual(NOTHING);
		expect(
			hers({
				opener: sets("word", "b", mine),
				choice: one("word", ["a", "c"]),
				list: list(at("word", { eq: "b" })),
			}).els,
		).toEqual(["choice"]);
		expect(
			hers({
				opener: sets("much", 9, mine),
				much: {
					type: "NumberField",
					props: { label: "Many", at: "/ui/much", max: 5 },
				},
				list: list(at("much", { gt: 5 })),
			}).els,
		).toEqual(["much"]);
		// Two that would have to be there already to bring each other up.
		expect(
			hers({
				opener: sets("a", true, mine),
				one: sets("b", true, at("a")),
				two: sets("a", true, at("b")),
				list: list(at("a")),
			}),
		).toEqual(NOTHING);
	});

	test("where conditions inside each other never hold together", () => {
		for (const [outer, inner] of [
			[at("word", { eq: "a" }), at("word", { eq: "b" })],
			[
				{ visible: { $state: "/data/some/value", gt: 3 } },
				{ visible: { $state: "/data/some/value", lt: 3 } },
			],
		] as Partial<El>[][])
			expect(
				hers(
					{
						word: one("word", ["a", "b"]),
						box: holds(["list", "walks"], outer),
						list: list(inner),
						walks: list({}, "walks"),
					},
					["word", "box"],
				).els,
			).toEqual(["box", "walks", "word"]);
		// The second place is set only as long as the first one is not.
		expect(
			hers(
				{
					a: sets("a", true, at("b", { ne: true })),
					b: sets("b", true, at("a", { ne: true })),
					box: holds(["list", "walks"], at("a")),
					list: list(at("b")),
					walks: list({}, "walks"),
				},
				["a", "b", "box"],
			).queries,
		).toEqual(["walks"]);
	});

	test("and a query of another part of hers stays", () => {
		expect(
			hers({
				opener: sets("more", true, mine),
				list: list(at("more")),
				again: list(),
			}),
		).toEqual({
			els: ["again"],
			queries: ["all"],
			kinds: ["note"],
			offers: [],
		});
	});
});

test("in a Space too tangled to be walked through, what was not come upon stays out and the rest is there", () => {
	const els: Record<Id, El> = {
		early: list(at("s0")),
		late: form(at("s39"), ["walk"]),
	};
	for (let step = 0; step < 40; step++)
		els[`t${step}`] = turn(`s${step}`, step ? at(`s${step - 1}`) : {});
	const left = hers(els);
	expect(left).toMatchObject({ queries: ["all"], kinds: ["note"], offers: [] });
	expect(left.els).toContain("early");
	expect(left.els).toContain("t1");
});

describe("what a control of hers brings up is sent", () => {
	test("whatever stands open at the start", () => {
		expect(
			hers({
				closes: sets("more", true, mine),
				list: list(at("more", { ne: true })),
			}).els,
		).toEqual(["list"]);
		// It is not `false` before somebody turned it on and off.
		expect(
			hers({
				closes: sets("more", false, mine),
				list: list(at("more", { eq: false })),
			}),
		).toEqual(NOTHING);
		expect(
			hers({ turn: turn("more"), list: list(at("more", { eq: false })) }).els,
		).toEqual(["list", "turn"]);
	});

	test("in boxes, tabs, folds, dialogs and rows, over several steps and pages", () => {
		const els: Record<Id, El> = {
			tabs: {
				type: "Tabs",
				props: { names: ["One", "Two"] },
				children: ["fold", "sheet"],
			},
			fold: {
				type: "Fold",
				props: { title: "Under it" },
				children: ["first"],
			},
			first: turn("a"),
			sheet: {
				type: "Dialog",
				props: { label: "Open", title: "Inside" },
				children: ["second"],
				...at("a"),
			},
			second: sets("word", "b"),
			rows: {
				type: "Stack",
				props: {},
				repeat: { query: "ten" },
				children: ["line"],
				...at("word", { eq: "b" }),
			},
			line: {
				type: "Text",
				props: { text: { $state: "/data/ten/row/what" } },
				visible: { $state: "/data/ten/row/what", ne: "x" },
			},
		};
		const def = space(els, ["tabs"]);
		def.queries.ten = { from: "note", pick: "rows", limit: 10 };
		const { rows, line, ...rest } = els;
		if (!rows || !line) throw new Error("no rows");
		def.pages = [
			{ id: "p", name: "P", side: [], main: ["tabs"], els: rest },
			{ id: "q", name: "Q", side: [], main: ["rows"], els: { rows, line } },
		];
		expect(sharedView(fits(def)).def.pages).toEqual(def.pages);
	});

	test("by whatever she types, as far as the field takes it", () => {
		const word: El = {
			type: "TextField",
			props: { label: "Word", at: "/ui/word" },
		};
		const much: El = {
			type: "NumberField",
			props: { label: "Many", at: "/ui/much", min: 2 },
		};
		expect(
			hers({
				word,
				much,
				secret: list(at("word", { eq: "open sesame" })),
				other: list(at("word", { ne: "open sesame" }), "walks"),
				form: form(at("much", { gt: 5 })),
				few: form(at("much", { lt: 2 }), ["walk"]),
			}).els,
		).toEqual(["form", "much", "other", "secret", "word"]);
	});
});

test("all that she is sent belongs to a part that a walk over her controls shows, in any Space", () => {
	let checked = 0;
	for (let seed = 1; seed <= 1500; seed++) {
		const def = randomSpace(seeded(seed), true);
		if (!checkDef(def, undefined, { runner: false }).ok) continue;
		checked++;
		const { def: left, offers } = sharedView(def);
		const shown = walked(left);
		const sent = left.pages.flatMap(({ els }) => Object.keys(els));
		expect([seed, sent.filter((id) => !shown.has(id))]).toEqual([seed, []]);
		const parts = left.pages.flatMap(({ els }) => Object.values(els));
		const drawn = JSON.stringify(parts);
		for (const query of Object.keys(left.queries))
			expect([seed, query, drawn.includes(query)]).toEqual([seed, query, true]);
		const forms = parts.flatMap(({ type, props }) =>
			type === "Entry" ? (props.kinds as Id[]) : [],
		);
		expect([seed, [...offers].toSorted()]).toEqual([
			seed,
			[...new Set(forms)].toSorted(),
		]);
	}
	expect(checked).toBeGreaterThan(1200);
});

test("and nothing that such a walk shows is kept from her, in any Space", () => {
	let checked = 0;
	for (let seed = 1; seed <= 1500; seed++) {
		const def = randomSpace(seeded(seed), false);
		if (!checkDef(def, undefined, { runner: false }).ok) continue;
		checked++;
		const parts = new Map(def.pages.flatMap(({ els }) => Object.entries(els)));
		const sent = new Set(
			sharedView(def).def.pages.flatMap(({ els }) => Object.keys(els)),
		);
		const kept = [...walked(def)].filter((id) => {
			const el = parts.get(id);
			// What only holds others goes with them, and a button with what it opens.
			return el && !el.children && el.type !== "Button" && !sent.has(id);
		});
		expect([seed, kept]).toEqual([seed, []]);
	}
	expect(checked).toBeGreaterThan(1200);
});
