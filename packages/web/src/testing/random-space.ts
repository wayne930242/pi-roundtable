import { evaluateVisibility } from "@json-render/core";
import { toRender } from "../space/render-spec.ts";
import type {
	El,
	Id,
	Literal,
	Page,
	PartType,
	SpaceDef,
	UiPath,
	VisibleWhen,
	Where,
} from "../space/types.ts";

/** Random Spaces, and a walk over their controls that knows nothing of how the server finds out. */

/** Numbers from 0 up to 1, the same ones for the same seed. */
export function seeded(seed: number): () => number {
	let at = seed >>> 0;
	return () => {
		at = (at + 0x6d2b79f5) >>> 0;
		let mixed = Math.imul(at ^ (at >>> 15), at | 1);
		mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
	};
}

const PLACES = {
	"/ui/on": [true, false],
	"/ui/deep": [true, false],
	"/ui/word": ["a", "b", "c"],
	"/ui/much": [1, 2, 3],
} as const satisfies Record<UiPath, readonly Literal[]>;
type Place = keyof typeof PLACES;
const NUMBERS = ["eq", "ne", "gt", "gte", "lt", "lte"] as const;

/**
 * A Space of two or three pages. Conditions stand on anything, nested, inverted and against each
 * other; every table has a query of its own, but for some that share one. `narrowed`: tables also
 * leave out rows by what is chosen, which changes on which side a switch stands at first.
 */
export function randomSpace(random: () => number, narrowed: boolean): SpaceDef {
	const chance = (of: number) => random() < of;
	const pick = <T>(from: readonly T[]): T =>
		from[Math.floor(random() * from.length)] as T;
	const queries: SpaceDef["queries"] = {
		some: { from: "note", pick: "count" },
		rows: { from: "note", pick: "rows", limit: 5 },
	};
	let count = 0;
	const kinds = ["note", "walk", "worry"];
	const compared = (place: string, values: readonly Literal[]) => {
		const to = pick(values);
		const op = typeof to === "number" ? pick(NUMBERS) : pick(["eq", "ne"]);
		return { $state: place, [op]: to } as unknown as VisibleWhen;
	};
	const when = (inRow: boolean): VisibleWhen => {
		if (inRow && chance(0.3))
			return compared("/data/rows/row/value", [1, 2, 3]);
		if (chance(0.15)) return { $state: "/me/owner", eq: chance(0.8) };
		if (chance(0.15)) return compared("/data/some/value", [1, 2, 3]);
		const place = pick(Object.keys(PLACES) as Place[]);
		return compared(place, PLACES[place]);
	};
	const queryOf = (): Id => {
		const known = Object.keys(queries).filter((id) => id.startsWith("q_"));
		if (known.length && chance(0.2)) return pick(known);
		const id = `q_${count++}`;
		queries[id] = { from: pick(kinds), pick: "rows" };
		return id;
	};
	const press = (): El => {
		const place = pick(Object.keys(PLACES) as Place[]);
		const on: El["on"] = {
			press: chance(0.8)
				? { do: "set", at: place, to: pick<Literal>(PLACES[place]) }
				: chance(0.5)
					? { do: "ask", text: "Why?" }
					: { do: "page", page: "p_0" },
		};
		return { type: "Button", props: { about: "It", label: "Do it" }, on };
	};
	const field = (): El =>
		pick<() => El>([
			() => ({
				type: "Toggle",
				props: { label: "Switch", at: pick(["/ui/on", "/ui/deep"]) },
			}),
			() => ({
				type: "Choice",
				props: { label: "One", at: "/ui/word", choices: ["a", "b"] },
			}),
			() => ({ type: "TextField", props: { label: "Word", at: "/ui/word" } }),
			() => ({
				type: "NumberField",
				props: {
					label: "Many",
					at: "/ui/much",
					...(chance(0.5) && { min: 2 }),
					...(chance(0.3) && { max: 2 }),
				},
			}),
		])();
	const part = (): El => {
		if (chance(0.25))
			return {
				type: "Entry",
				props: { title: "Note it", kinds: [pick(kinds)] },
			};
		const where: Where[] = [
			{ f: "done", op: "eq", at: "/ui/on", any: chance(0.5) },
		];
		return {
			type: "Table",
			props: {
				queries: [queryOf()],
				columns: ["text"],
				...(narrowed && chance(0.4) && { where }),
			},
		};
	};
	const pageOf = (id: Id): Page => {
		const els: Record<Id, El> = {};
		const add = (depth: number, inRow = false): Id => {
			const own = `e_${count++}`;
			const el: El =
				depth < 3 && chance(depth ? 0.3 : 0.5)
					? holder(depth, inRow)
					: inRow
						? { type: "Text", props: { text: "Hello" } }
						: pick([press, press, field, part, part])();
			if (chance(0.55)) el.visible = when(inRow);
			els[own] = el;
			return own;
		};
		const holder = (depth: number, inRow: boolean): El => {
			const children = Array.from({ length: pick([1, 2, 2, 3]) }, () =>
				add(depth + 1, inRow),
			);
			if (!inRow && chance(0.15))
				return {
					type: "Stack",
					props: {},
					repeat: { query: "rows" },
					children: [add(depth + 1, true)],
				};
			const type = inRow
				? "Stack"
				: pick<PartType>(["Stack", "Section", "Fold", "Dialog", "Tabs"]);
			if (type === "Tabs" && children.length > 1)
				return {
					type,
					props: { names: children.map((_, at) => `Tab ${at}`) },
					children,
				};
			const props: Partial<Record<PartType, object>> = {
				Section: { title: "Part" },
				Fold: { title: "Part" },
				Dialog: { label: "Open", title: "Part" },
			};
			return type === "Tabs"
				? { type: "Stack", props: {}, children }
				: { type, props: { ...props[type] }, children };
		};
		const main = Array.from({ length: pick([2, 3, 4]) }, () => add(0));
		return { id, name: "Page", main, side: [], els };
	};
	const pages = Array.from({ length: pick([1, 2]) }, (_, at) =>
		pageOf(`p_${at}`),
	).map(placedOnly);
	const fields: SpaceDef["kinds"][number]["fields"] = [
		{ id: "what", name: "What", type: "text" },
		{ id: "done", name: "Done", type: "check", optional: true },
		{ id: "much", name: "Much", type: "number", optional: true },
	];
	return written({
		v: 1,
		kinds: kinds.map((id) => ({ id, name: id, show: "{what}", fields })),
		queries,
		pages,
	});
}

/** The page without what was made for it and stands nowhere. */
function placedOnly(page: Page): Page {
	const els: Record<Id, El> = {};
	const walk = (ids: readonly Id[]) => {
		for (const id of ids) {
			const el = page.els[id];
			if (!el) continue;
			els[id] = el;
			walk(el.children ?? []);
		}
	};
	walk(page.main);
	return { ...page, els };
}
/** The Space without conditions on places that nothing in it writes, which the check refuses. */
function written(def: SpaceDef): SpaceDef {
	const els = def.pages.flatMap((page) => Object.values(page.els));
	const places = new Set(
		els.flatMap(({ props, on }) => [
			props.at,
			...(on?.press?.do === "set" ? [on.press.at] : []),
		]),
	);
	for (const el of els) {
		if (el.visible?.$state.startsWith("/ui/") && !places.has(el.visible.$state))
			delete el.visible;
		if (el.props.where && !places.has("/ui/on")) delete el.props.where;
	}
	return def;
}

type Ui = Partial<Record<string, Literal>>;

/** What a control does to the page's state, as the page's own fields do it. */
function movesOf(def: SpaceDef, { type, props, on }: El, ui: Ui): Ui[] {
	const press = on?.press;
	if (press?.do === "set") return [{ ...ui, [press.at]: press.to }];
	const at = props.at as string;
	const where = def.pages
		.flatMap(({ els }) => Object.values(els))
		.flatMap((el) => (el.props.where as Where[] | undefined) ?? [])
		.filter((one) => one.at === at);
	const emptied = { ...ui };
	delete emptied[at];
	if (type === "Toggle") {
		const stands = ui[at] ?? where.some(({ any }) => any === true);
		return [{ ...ui, [at]: !stands }];
	}
	if (type === "Choice")
		return (props.choices as string[]).map((one) => ({ ...ui, [at]: one }));
	if (type === "TextField")
		return [
			emptied,
			...["a", "b", "c", "d"].map((one) => ({ ...ui, [at]: one })),
		];
	if (type === "NumberField") {
		const { min = -9, max = 9 } = props as { min?: number; max?: number };
		return [
			emptied,
			...[0, 1, 1.5, 2, 2.5, 3, 4]
				.filter((one) => one >= min && one <= max)
				.map((one) => ({ ...ui, [at]: one })),
		];
	}
	return [];
}

/**
 * Every element that comes up for someone who is not the owner while he presses, turns and types
 * whatever stands before him, whatever the numbers are; as the renderer itself decides it.
 */
export function walked(def: SpaceDef, independent = false): Set<Id> {
	const seen = new Set<Id>();
	const specs = def.pages.map((page) => toRender(def, page.id));
	const numbers = [0, 1, 1.5, 2, 2.5, 3, 4];
	const reads = JSON.stringify(def.pages);
	const rows = reads.includes("/row/value") ? numbers : [0];
	const counts = reads.includes("/data/some/") ? [0, 1, 2, 3, 4] : [0];
	const known = new Set<string>();
	const next: { ui: Ui; presses: number }[] = [{ ui: {}, presses: 0 }];
	const controls = new Set<El>();
	for (const { ui, presses } of next) {
		const key = JSON.stringify(Object.entries(ui).sort());
		if (known.has(key)) continue;
		known.add(key);
		const here = new Set<El>();
		for (const some of counts) {
			const model = {
				me: { owner: false },
				data: { some: { value: some } },
				ui: Object.fromEntries(
					Object.entries(ui).map(([at, value]) => [
						at.slice("/ui/".length),
						value,
					]),
				),
			};
			for (const [at, page] of def.pages.entries()) {
				const elements = specs[at]?.elements ?? {};
				const up = (ids: readonly Id[], row: object | undefined) => {
					for (const id of ids) {
						const el = page.els[id];
						const context = {
							stateModel: model,
							...(row && { repeatItem: row }),
						};
						if (!el || !evaluateVisibility(elements[id]?.visible, context))
							continue;
						seen.add(id);
						if (el.props.at || el.on?.press?.do === "set") here.add(el);
						if (el.repeat)
							for (const value of rows) up(el.children ?? [], { value });
						else up(el.children ?? [], row);
					}
				};
				up([...page.main, ...page.side], undefined);
			}
		}
		// Concrete lower bound: every walk of at most six presses, allowing answers to change.
		// Upper bound: once a control is found, try it in every state, even if now hidden.
		if (independent) {
			const before = controls.size;
			for (const el of here) controls.add(el);
			if (before !== controls.size) {
				known.clear();
				next.push({ ui: {}, presses: 0 });
			}
		} else if (presses === 6) continue;
		for (const el of independent ? controls : here)
			for (const moved of movesOf(def, el, ui))
				next.push({ ui: moved, presses: presses + 1 });
	}
	return seen;
}
