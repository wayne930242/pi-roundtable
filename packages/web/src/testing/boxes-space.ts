import { health } from "../space/example/health.ts";
import type { El, Id, SpaceDef, VisibleWhen } from "../space/types.ts";
import { type Change, changed, pageOf } from "./builder-told.ts";

/** Spaces whose parts stand in boxes of every kind, and hands to put them in others. */

const el = (type: El["type"], props: object, more: Partial<El> = {}): El => ({
	type,
	props: { ...props },
	...more,
});
const box = (
	type: El["type"],
	props: object,
	children: Id[],
	more: Partial<El> = {},
) => el(type, props, { children, ...more });

/** Every part has a name that no other has, so a sentence tells which one it is about. */
export const boxes: SpaceDef = {
	v: 1,
	kinds: [
		{
			id: "walk",
			name: "Walk",
			show: "{km} km",
			fields: [
				{ id: "km", name: "Distance", type: "number", min: 0, max: 50 },
				{ id: "where", name: "Where", type: "text" },
			],
		},
		{
			id: "run",
			name: "Run",
			show: "{km}",
			fields: [{ id: "km", name: "Distance", type: "number", min: 0, max: 50 }],
		},
	],
	queries: {
		walks: { from: "walk", pick: "rows", limit: 50 },
		far: {
			name: "Far walks",
			from: "walk",
			pick: "rows",
			all: [{ f: "km", op: "gt", v: 5 }],
			limit: 50,
		},
		runs: { from: "run", pick: "rows" },
		n: { name: "Walks taken", from: "walk", pick: "count" },
		km: { name: "All the way", from: "walk", pick: "sum", of: "km" },
		rk: { name: "All runs", from: "run", pick: "sum", of: "km" },
	},
	pages: [
		{
			id: "one",
			name: "One",
			main: ["box", "each", "sec"],
			side: ["form", "col", "more", "tabs"],
			els: {
				box: box("Stack", {}, ["alpha", "table", "grid"]),
				alpha: el("Text", { text: "Alpha" }),
				table: el("Table", {
					title: "Every walk",
					queries: ["walks"],
					columns: ["when", "text"],
				}),
				grid: box("Grid", { cols: 2 }, ["way", "gamma"]),
				way: el("Progress", {
					label: "Way",
					value: { $state: "/data/km/value" },
					max: 90,
				}),
				gamma: el("Text", { text: "Gamma" }),
				each: box("Stack", {}, ["line"], { repeat: { query: "walks" } }),
				line: el("Text", { title: "Line", text: "A walk" }),
				sec: box("Section", { title: "Runs" }, ["chart", "ask"]),
				chart: el("Chart", {
					title: "Run line",
					form: "line",
					query: "runs",
					limit: [10],
				}),
				ask: el(
					"Button",
					{ about: "Ask about it", label: "Ask" },
					{ on: { press: { do: "ask", text: "How far?" } } },
				),
				form: el("Entry", { title: "Note it", kinds: ["walk", "run"] }),
				col: box("Stack", {}, ["first", "second"]),
				first: el("Notice", { text: "First" }),
				second: el("Notice", { text: "Second" }),
				more: box("Dialog", { label: "More", title: "All of it" }, ["far"]),
				far: el("Table", {
					title: "Far ones",
					queries: ["far"],
					columns: ["when", "where"],
				}),
				tabs: box("Tabs", { names: ["Left", "Right"] }, ["left", "right"]),
				left: box("Stack", {}, ["east", "north"]),
				east: el("Text", { text: "East" }),
				north: el("Text", { text: "North" }),
				right: el("Text", { text: "West" }),
			},
		},
		{
			id: "two",
			name: "Two",
			main: ["nums"],
			side: [],
			els: { nums: el("Numbers", { lead: "km", rest: ["rk", "n"] }) },
		},
	],
};

export const until = (lt: number): VisibleWhen => ({
	$state: "/data/n/value",
	lt,
});
export const mine: VisibleWhen = { $state: "/me/owner", eq: true };
export const theirs: VisibleWhen = { $state: "/me/owner", eq: false };

/** The same with boxes that come and go, or that only one side sees. */
export const guarded = changed(boxes, (def) => {
	const { els } = pageOf(def, "one");
	for (const [id, visible] of [
		["col", until(40)],
		["sec", mine],
		["grid", theirs],
		["first", until(7)],
	] as const) {
		const found = els[id];
		if (found) found.visible = visible;
	}
});

const listsOn = (def: SpaceDef, page: Id): Id[][] => {
	const { main, side, els } = pageOf(def, page);
	return [
		main,
		side,
		...Object.values(els).flatMap((el) => (el.children ? [el.children] : [])),
	];
};
const holding = (def: SpaceDef, page: Id, id: Id) =>
	listsOn(def, page).find((list) => list.includes(id)) ?? [];

/** Puts neighbours into a new box that stands where the first of them stood. */
export const wrap =
	(page: Id, id: Id, around: Partial<El>, ...ids: Id[]): Change =>
	(def) => {
		const list = holding(def, page, ids[0] ?? "");
		const at = list.indexOf(ids[0] ?? "");
		list.splice(at, ids.length, id);
		pageOf(def, page).els[id] = {
			type: "Stack",
			props: {},
			...structuredClone(around),
			children: ids,
		};
	};
/** Takes a box away; what is in it stays where it stood. */
export const unwrap =
	(page: Id, id: Id): Change =>
	(def) => {
		const list = holding(def, page, id);
		const { els } = pageOf(def, page);
		list.splice(list.indexOf(id), 1, ...(els[id]?.children ?? []));
		delete els[id];
	};
/** Puts a part last in another box, or in a column. */
export const into =
	(page: Id, id: Id, to: Id | "main" | "side"): Change =>
	(def) => {
		const from = holding(def, page, id);
		from.splice(from.indexOf(id), 1);
		const on = pageOf(def, page);
		const list = to === "main" || to === "side" ? on[to] : on.els[to]?.children;
		if (!list) throw new Error(`${to} holds nothing`);
		list.push(id);
	};
/** Another element under the same id; a box keeps what is in it. */
export const swap =
	(page: Id, id: Id, other: Partial<El>): Change =>
	(def) => {
		const { els } = pageOf(def, page);
		const { children } = els[id] ?? {};
		els[id] = {
			type: "Text",
			props: {},
			...structuredClone(other),
			...(children && { children }),
		};
	};
export const all =
	(...changes: Change[]): Change =>
	(def) => {
		for (const change of changes) change(def);
	};
/** Enough on a page that it is the one drawn. */
export const asked =
	(page: Id, count = 12): Change =>
	(def) => {
		const { main, els } = pageOf(def, page);
		for (let n = 0; n < count; n++) {
			main.push(`asked_${n}`);
			els[`asked_${n}`] = { type: "Text", props: { text: `Hello ${n}` } };
		}
	};
/** The page "bp" of the health Space with its form and its table in one box. */
export const boxed = (visible?: VisibleWhen): SpaceDef =>
	changed(
		health,
		wrap("bp", "own", { ...(visible && { visible }) }, "bp_entry", "bp_high"),
	);

const inside = (def: SpaceDef, page: Id, id: Id): Id[] =>
	(pageOf(def, page).els[id]?.children ?? []).flatMap((child) => [
		child,
		...inside(def, page, child),
	]);
/** Every part of a page wrapped, unwrapped, put into each other box, and swapped under its own id. */
export function* boxChanges(
	def: SpaceDef,
	page: Id,
): Generator<{ name: string; make: Change }> {
	const { els } = pageOf(def, page);
	const holders = Object.keys(els).filter((id) => els[id]?.children);
	const around: Record<string, Partial<El>> = {
		"a box": {},
		"a row": { props: { dir: "across" } },
		"a box that comes and goes": { visible: until(40) },
		"a box of his": { visible: mine },
		"a box that repeats": { repeat: { query: "walks" } },
		"a section": { type: "Section", props: { title: "Boxed" } },
		"a fold": { type: "Fold", props: { title: "Boxed" } },
	};
	for (const [id, part] of Object.entries(els)) {
		for (const [name, box] of Object.entries(around))
			yield { name: `${id} in ${name}`, make: wrap(page, "around", box, id) };
		for (const to of ["main", "side", ...holders])
			if (to !== id && !inside(def, page, id).includes(to))
				yield { name: `${id} into ${to}`, make: into(page, id, to) };
		if (part.children) {
			yield { name: `${id} unwrapped`, make: unwrap(page, id) };
			for (const [type, props] of [
				["Stack", {}],
				["Grid", { cols: 2 }],
				["Section", { title: "Swapped" }],
				["Fold", { title: "Swapped" }],
			] as const)
				if (type !== part.type)
					yield {
						name: `${id} is a ${type}`,
						make: swap(page, id, { type, props }),
					};
		} else
			for (const [type, props] of [
				["Text", { text: "Swapped" }],
				["Notice", { title: nameOf(part), text: "Swapped" }],
				["Entry", { title: nameOf(part), kinds: ["walk"] }],
			] as const)
				if (type !== part.type)
					yield {
						name: `${id} is a ${type}`,
						make: swap(page, id, { type, props }),
					};
	}
}
/** What a part of these Spaces is called. */
export const nameOf = ({ props }: El): string =>
	`${props.title ?? props.label ?? props.text}`;
