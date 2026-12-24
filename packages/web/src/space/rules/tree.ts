import { LIMITS } from "../limits.ts";
import type { Id } from "../types.ts";
import { own, type Raw, type Reader, step } from "./reader.ts";

/** Where an element stands: what it holds, and the query whose rows it is drawn for. */
export interface Placed {
	children: Id[];
	repeat?: Id;
}
/** By id as written; undefined for one that could not be read, so that naming it is no second fault. */
export type Els = ReadonlyMap<string, { raw: Raw; path: string } | undefined>;

/**
 * Follows `main`, `side` and every `children` once. Each element stands in exactly one place, so
 * the walk ends however the ids point at each other.
 */
export function placeAll(
	r: Reader,
	page: Raw,
	path: string,
	els: Els | undefined,
): { main: Id[]; side: Id[]; placed: Map<Id, Placed> } {
	const placed = new Map<Id, Placed>();
	// Refused as a whole already: naming each element that is missing now would hide that.
	if (!els) return { main: [], side: [], placed };
	const above = new Set<Id>();
	let deep = false;

	const names = (raw: Raw, path: string, key: string, min: number) =>
		r.need(raw, path, key, (v, path) =>
			r.list(v, path, { min, max: LIMITS.elements }, (id, path) => {
				if (typeof id === "string" && els.has(id))
					return els.get(id) && { id, path };
				return r.add(
					"unknown_element",
					path,
					"names no element in this page's `els`",
				);
			}),
		) ?? [];

	const walk = (
		{ id, path }: { id: Id; path: string },
		depth: number,
		repeat: Id | undefined,
	): void => {
		if (placed.has(id)) {
			if (above.has(id))
				r.add("cycle", path, `\`${id}\` would stand inside itself`);
			else r.add("placed_twice", path, `\`${id}\` already stands elsewhere`);
			return;
		}
		const el = els.get(id);
		if (!el) return;
		if (depth > LIMITS.depth && !deep) {
			deep = true;
			r.add("too_deep", path, `elements nest at most ${LIMITS.depth} deep`);
		}
		const children = Object.hasOwn(el.raw, "children")
			? names(el.raw, el.path, "children", 0)
			: [];
		placed.set(id, {
			children: children.map((child) => child.id),
			...(repeat && { repeat }),
		});
		const inner = repeats(el.raw);
		if (inner && repeat)
			r.add(
				"bad_repeat",
				step(el.path, "repeat"),
				"an element that repeats cannot stand in another one",
			);
		above.add(id);
		for (const child of children) walk(child, depth + 1, inner ?? repeat);
		above.delete(id);
	};

	const main = names(page, path, "main", 1);
	const side = names(page, path, "side", 0);
	for (const root of [...main, ...side]) walk(root, 1, undefined);

	const named = new Set(
		[...els.values()].flatMap((el) =>
			Array.isArray(el?.raw.children) ? el.raw.children : [],
		),
	);
	const left = () =>
		[...els].flatMap(([id, el]) =>
			el && !placed.has(id) ? { id, path: el.path } : [],
		);
	for (const { id, path } of left().filter(({ id }) => !named.has(id))) {
		r.add("not_placed", path, "stands in no `main`, `side` or `children`");
		walk({ id, path }, 1, undefined);
	}
	// What is still left is named only by itself, over one or more steps.
	for (const { id, path } of left())
		if (!placed.has(id)) walk({ id, path }, 1, undefined);
	return {
		main: main.map(({ id }) => id),
		side: side.map(({ id }) => id),
		placed,
	};
}

function repeats(raw: Raw): Id | undefined {
	const repeat = own(raw, "repeat");
	const query =
		repeat !== null && typeof repeat === "object"
			? own(repeat as Raw, "query")
			: undefined;
	return typeof query === "string" ? query : undefined;
}
