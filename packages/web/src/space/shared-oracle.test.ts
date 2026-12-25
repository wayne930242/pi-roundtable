import { expect, test } from "bun:test";
import {
	evaluateVisibility,
	type VisibilityCondition,
} from "@json-render/core";
import { seeded } from "../testing/random-space.ts";
import { holds } from "./answers.ts";
import { checkDef } from "./definition.ts";
import { rowsShown } from "./filter.ts";
import { isPart } from "./parts.ts";
import { toRender } from "./render-spec.ts";
import { sharedView } from "./shared-view.ts";
import type {
	Cond,
	El,
	Id,
	Literal,
	Page,
	Query,
	QueryRow,
	SpaceDef,
	StatePath,
	UiPath,
	Vals,
	VisibleWhen,
	Where,
} from "./types.ts";

const S = ["a", "b", "c"];
const N = [1, 2, 3];
// Comparisons only name integers from 1 through 3. Include the open intervals too.
const grid = [-1, 0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6];
const words = [...S, "ab", "zz"];
const places: Record<UiPath, Literal[]> = {
	"/ui/on": [true, false],
	"/ui/w": S,
	"/ui/w2": S,
	"/ui/m": N,
	"/ui/m2": N,
};
const ops = ["eq", "ne", "gt", "gte", "lt", "lte"] as const;
const equality = ["eq", "ne"] as const;
const rowIds = ["t0", "t1", "t2"];

function make(seed: number): SpaceDef {
	const random = seeded(seed);
	const coin = (p = 0.5) => random() < p;
	const pick = <T>(all: readonly T[]): T =>
		all[Math.floor(random() * all.length)] as T;
	const place = () => pick(Object.keys(places)) as UiPath;
	const cond = (): Cond =>
		pick<() => Cond>([
			() => ({ f: "mood", op: pick(equality), v: pick(S) }),
			() => ({ f: "done", op: pick(equality), v: coin() }),
			() => ({ f: "much", op: pick(ops), v: pick(N) }),
			() => ({ f: "what", op: pick(equality), v: pick(S) }),
		])();
	const queries: Record<Id, Query> = {
		cnt: { from: "note", pick: "count" },
		lst: { from: "note", pick: "last" },
	};
	for (const id of rowIds)
		queries[id] = {
			from: "note",
			pick: "rows",
			limit: 10,
			...(coin() && { all: Array.from({ length: pick([1, 2]) }, cond) }),
			...(coin(0.3) && { any: [cond()] }),
		};
	const cmp = ($state: StatePath, values: Literal[]): VisibleWhen => {
		const v = pick(values);
		return {
			$state,
			[typeof v === "number" ? pick(ops) : pick(equality)]: v,
		} as VisibleWhen;
	};
	const vis = (q?: string): VisibleWhen => {
		if (q && coin(0.7))
			return pick([
				() => cmp(`/data/${q}/row/mood`, S),
				() => cmp(`/data/${q}/row/much`, N),
				() => cmp(`/data/${q}/row/done`, [true, false]),
				() => cmp(`/data/${q}/row/what`, S),
			])();
		if (coin(0.08)) return cmp("/me/owner", [true, false]);
		if (coin(0.12))
			return cmp(pick(["/data/cnt/value", "/data/lst/value"] as const), [
				0,
				...N,
			]);
		const at = place();
		return cmp(at, places[at] ?? []);
	};
	const where = (): Where[] =>
		Array.from({ length: pick([1, 1, 2, 3]) }, () =>
			pick<() => Where>([
				() => ({
					f: "done",
					op: "eq",
					at: "/ui/on",
					...(coin(0.4) && { any: coin() }),
				}),
				() => ({
					f: "mood",
					op: pick(["eq", "eq", "has"] as const),
					at: pick(["/ui/w", "/ui/w2"] as const),
					...(coin(0.3) && { any: pick(S) }),
				}),
				() => ({
					f: "what",
					op: pick(["has", "eq"] as const),
					at: pick(["/ui/w", "/ui/w2"] as const),
					...(coin(0.2) && { any: pick(S) }),
				}),
				() => ({
					f: "much",
					op: pick(["lte", "gte", "eq"] as const),
					at: pick(["/ui/m", "/ui/m2"] as const),
				}),
			])(),
		);
	const control = (): El => {
		const at = place();
		const props = { label: "x", at };
		const set: El = {
			type: "Button",
			props: { about: "x", label: "y" },
			on: { press: { do: "set", at, to: pick(places[at] ?? []) } },
		};
		return pick<El>([
			set,
			at === "/ui/on"
				? { type: "Toggle", props }
				: at.startsWith("/ui/m")
					? {
							type: "NumberField",
							props: {
								...props,
								...(coin(0.4) && { min: pick([1, 2]) }),
								...(coin(0.4) && { max: pick([2, 3]) }),
							},
						}
					: coin(0.4)
						? { type: "TextField", props }
						: {
								type: "Choice",
								props: { ...props, choices: pick([["a", "b"], ["b", "c"], S]) },
							},
		]);
	};
	const leaf = (): El =>
		pick<() => El>([
			() => ({ type: "Entry", props: { title: "x", kinds: ["note"] } }),
			() => ({
				type: "Table",
				props: {
					queries: [pick(rowIds)],
					columns: ["text"],
					...(coin() && { where: where() }),
				},
			}),
			() => ({
				type: "Text",
				props: { text: { $state: pick(["/ui/w", "/ui/w2"]) } },
			}),
		])();
	let n = 0;
	const page = (id: string): Page => {
		const els: Page["els"] = {};
		function add(depth: number, q?: string): Id {
			const id = `e${n++}`;
			let el: El;
			if (depth < 4 && coin(depth ? 0.45 : 0.65)) {
				const kids = (num: number, x = q) =>
					Array.from({ length: num }, () => add(depth + 1, x));
				if (!q && coin()) {
					const query = pick(rowIds);
					el = {
						type: "Stack",
						props: {},
						repeat: { query, ...(coin(0.7) && { where: where() }) },
						children: kids(pick([1, 2, 3]), query),
					};
				} else el = { type: "Stack", props: {}, children: kids(pick([1, 2])) };
			} else
				el = q
					? {
							type: "Text",
							props: {
								text: { $state: `/data/${q}/row/${pick(["what", "text"])}` },
							},
						}
					: pick([control, control, leaf])();
			if (coin(0.6)) el.visible = vis(q);
			els[id] = el;
			return id;
		}
		return {
			id,
			name: "P",
			main: Array.from({ length: pick([2, 3, 4]) }, () => add(0)),
			side: [],
			els,
		};
	};
	const pages = Array.from({ length: pick([1, 2]) }, (_, i) => page(`p${i}`));
	const all = pages.flatMap((p) => Object.values(p.els));
	const writers = new Set(all.map((e) => gives(e)?.[0]));
	for (const e of all) {
		if (e.visible?.$state.startsWith("/ui/") && !writers.has(e.visible.$state))
			delete e.visible;
		for (const h of [e.props, e.repeat])
			if (h?.where) {
				const left = (h.where as Where[]).filter((w) => writers.has(w.at));
				if (left.length) h.where = left;
				else delete h.where;
			}
		const path = (e.props.text as { $state?: string } | undefined)?.$state;
		if (path?.startsWith("/ui/") && !writers.has(path)) e.props.text = "x";
	}
	return {
		v: 1,
		kinds: [
			{
				id: "note",
				name: "Note",
				show: "{what}",
				fields: [
					{ id: "what", name: "What", type: "text" },
					{
						id: "mood",
						name: "Mood",
						type: "choice",
						choices: S,
						optional: true,
					},
					{ id: "done", name: "Done", type: "check", optional: true },
					{
						id: "much",
						name: "Much",
						type: "number",
						optional: true,
						...(coin(0.3) && { min: 1, max: 5 }),
					},
				],
			},
		],
		queries,
		pages,
	};
}

function gives(el: El): [string, Literal[]] | undefined {
	const press = el.on?.press;
	if (press?.do === "set") return [press.at, [press.to]];
	if (isPart("Toggle")(el)) return [el.props.at, [true, false]];
	if (isPart("Choice")(el)) return [el.props.at, el.props.choices];
	if (isPart("TextField")(el)) return [el.props.at, words];
	if (isPart("NumberField")(el))
		return [
			el.props.at,
			grid.filter((x) => x >= (el.props.min ?? 0) && x <= (el.props.max ?? 9)),
		];
}

/** Enumerate real candidate records, including ones written before a field existed. */
function rowsFor({ all = [], any }: Query, numbers: number[]): QueryRow[] {
	const rows: QueryRow[] = [];
	for (const mood of [undefined, ...S])
		for (const done of [undefined, true, false])
			for (const much of [undefined, ...numbers])
				for (const what of [undefined, ...words]) {
					const vals: Vals = {
						...(what !== undefined && { what }),
						...(mood !== undefined && { mood }),
						...(done !== undefined && { done }),
						...(much !== undefined && { much }),
					};
					if (
						all.every((c) => holds(c, vals)) &&
						(!any || any.some((c) => holds(c, vals)))
					)
						rows.push({
							id: "x",
							kind: "note",
							at: "",
							when: "",
							text: what ?? "",
							version: 1,
							vals,
							value: much ?? null,
						});
				}
	return rows;
}
interface Step {
	visible: VisibilityCondition | undefined;
	path: string;
	inner: boolean;
}
interface Part {
	id: Id;
	el: El;
	chain: Step[];
	repeat: El["repeat"];
}
/** A slower, independent oracle: try every combination at the places a part reads,
 * leaving visibility to the renderer and row filtering to the page. */
function opens(
	def: SpaceDef,
	rows: Map<string, QueryRow[]>,
	numbers: number[],
) {
	const ui = new Map<string, Set<Literal>>();
	const parts: Part[] = [];
	for (const page of def.pages) {
		const spec = toRender(def, page.id);
		const up = (ids: Id[], above: Step[], repeat?: El["repeat"]) => {
			for (const id of ids) {
				const el = page.els[id];
				if (!el) continue;
				const chain = el.visible
					? [
							...above,
							{
								visible: spec.elements[id]?.visible,
								path: el.visible.$state,
								inner: !!repeat,
							},
						]
					: above;
				parts.push({ id, el, chain, repeat });
				up(el.children ?? [], chain, el.repeat ?? repeat);
			}
		};
		up([...page.main, ...page.side], []);
	}
	const seen = new Set<Id>();
	let more = true;
	while (more) {
		more = false;
		for (const { id, el, chain, repeat } of parts) {
			if (seen.has(id)) continue;
			const paths = chain.map((c) => c.path);
			const places = [
				...new Set([
					...paths.filter((p) => p.startsWith("/ui/")),
					...(repeat?.where ?? []).map((w) => w.at),
				]),
			];
			const counts = paths.includes("/data/cnt/value")
				? [0, 1, 2, 3, 4, 5]
				: [0];
			const last = paths.includes("/data/lst/value")
				? [null, ...numbers]
				: [null];
			const outer = chain.filter((x) => !x.inner),
				inner = chain.filter((x) => x.inner);
			function can(i: number, state: Vals): boolean {
				const path = places[i];
				if (path) {
					if (can(i + 1, state)) return true;
					for (const v of ui.get(path) ?? [])
						if (can(i + 1, { ...state, [path.slice(4)]: v })) return true;
					return false;
				}
				for (const cv of counts)
					for (const lv of last) {
						const stateModel = {
							me: { owner: false },
							data: { cnt: { value: cv }, lst: { value: lv } },
							ui: state,
						};
						if (
							!outer.every((x) => evaluateVisibility(x.visible, { stateModel }))
						)
							continue;
						if (!repeat) return true;
						for (const row of rowsShown(
							rows.get(repeat.query) ?? [],
							repeat.where,
							state,
						))
							if (
								inner.every((x) =>
									evaluateVisibility(x.visible, {
										stateModel,
										repeatItem: row,
									}),
								)
							)
								return true;
					}
				return false;
			}
			if (!can(0, {})) continue;
			seen.add(id);
			more = true;
			const g = gives(el);
			if (g) ui.set(g[0], new Set([...(ui.get(g[0]) ?? []), ...g[1]]));
		}
	}
	return seen;
}

test("a shared page sends only reachable parts and keeps every reachable line openable", () => {
	let checked = 0;
	for (let seed = 1; seed <= 1200; seed++) {
		const def = make(seed);
		if (!checkDef(def, undefined, { runner: false }).ok) continue;
		checked++;
		const f = def.kinds[0]?.fields.find((f) => f.id === "much");
		const numbers = grid.filter(
			(x) => x >= (f?.min ?? -1) && x <= (f?.max ?? 9),
		);
		const rows = new Map<string, QueryRow[]>();
		for (const page of def.pages)
			for (const { repeat } of Object.values(page.els)) {
				if (repeat && !rows.has(repeat.query))
					rows.set(
						repeat.query,
						rowsFor(def.queries[repeat.query] as Query, numbers),
					);
			}
		const left = sharedView(def).def;
		const parts = new Map(def.pages.flatMap((p) => Object.entries(p.els)));
		const sent = new Map(left.pages.flatMap((p) => Object.entries(p.els)));
		const hers = opens(def, rows, numbers),
			still = opens(left, rows, numbers);
		const reads = new Set<string>();
		for (const [id, e] of sent) {
			expect({ seed, id, reachable: hers.has(id) && still.has(id) }).toEqual({
				seed,
				id,
				reachable: true,
			});
			if (e.visible) reads.add(e.visible.$state);
			for (const w of [
				...((e.props.where as Where[]) ?? []),
				...(e.repeat?.where ?? []),
			]) {
				reads.add(w.at);
				const writers = [...sent.values()].map(gives);
				expect([
					seed,
					id,
					writers.some((g) => g?.[0] === w.at && g[1].some((v) => v !== w.any)),
				]).toEqual([seed, id, true]);
			}
			const text = e.props.text as { $state?: string } | undefined;
			if (text?.$state) reads.add(text.$state);
		}
		for (const id of hers) {
			const el = parts.get(id);
			if (!el || el.children) continue;
			const g = gives(el);
			if (
				g &&
				["Button", "Toggle", "Choice"].includes(el.type) &&
				!reads.has(g[0])
			)
				continue;
			expect([seed, id, sent.has(id)]).toEqual([seed, id, true]);
		}
	}
	expect(checked).toBeGreaterThan(850);
}, 20000);
