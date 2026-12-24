import type { El, Id, Page, SpaceDef } from "../types.ts";
import { same } from "./fitness.ts";

/** How two definitions differ, place by place. It knows no part of the catalog by name. */

export type Place = readonly (string | number)[];
type Held = Readonly<Record<string | number, unknown>>;
const isHeld = (value: unknown): value is Held =>
	value !== null && typeof value === "object";

export const valueAt = (value: unknown, place: Place): unknown =>
	place.reduce<unknown>(
		(at, key) => (isHeld(at) && Object.hasOwn(at, key) ? at[key] : undefined),
		value,
	);

/**
 * Every place at which `now` is not what `was` is, as far down as both go. What is there on one
 * side alone is one place; of a list that was not there, each item is one more.
 */
export function* differing(
	was: unknown,
	now: unknown,
	at: Place = [],
): Generator<Place> {
	if (same(was, now)) return;
	const both =
		isHeld(was) && isHeld(now) && Array.isArray(was) === Array.isArray(now);
	if (!both) yield at;
	if (both || (was === undefined && Array.isArray(now)))
		for (const key of new Set([
			...Object.keys((was as Held) ?? {}),
			...Object.keys(now as Held),
		]))
			yield* differing(valueAt(was, [key]), valueAt(now, [key]), [...at, key]);
}

/** A copy of `now` that is at one place as `was` is. */
export function asBefore<T>(now: T, was: unknown, place: Place): T {
	if (!place.length) return structuredClone(was) as T;
	const copy = structuredClone(now);
	const holder = valueAt(copy, place.slice(0, -1));
	const key = place.at(-1) ?? "";
	const before = valueAt(was, place);
	if (before !== undefined)
		(holder as Record<string | number, unknown>)[key] = structuredClone(before);
	else if (Array.isArray(holder)) holder.splice(Number(key), 1);
	else delete (holder as Record<string | number, unknown>)[key];
	return copy;
}

/** Those of `now` that do not stand in the order of `was` any more, the fewest that explain it. */
export function outOfOrder(was: readonly Id[], now: readonly Id[]): Id[] {
	const kept = now.filter((id) => was.includes(id));
	/** The longest run in the old order that ends with each of them. */
	const runs: Id[][] = [];
	for (const [index, id] of kept.entries()) {
		const before = runs
			.slice(0, index)
			.filter((_, at) => was.indexOf(kept[at] ?? "") < was.indexOf(id));
		const longest = before.reduce<Id[]>(
			(best, run) => (run.length > best.length ? run : best),
			[],
		);
		runs.push([...longest, id]);
	}
	const still = runs.reduce<Id[]>(
		(best, run) => (run.length > best.length ? run : best),
		[],
	);
	return kept.filter((id) => !still.includes(id));
}

/** The lists that elements of a page stand in, by what holds them. */
const listsOf = ({ main, side, els }: Page): Map<string, readonly Id[]> =>
	new Map([
		["/main", main],
		["/side", side],
		...Object.entries(els).flatMap(
			([id, { children }]): [string, readonly Id[]][] =>
				children ? [[id, children]] : [],
		),
	]);

/** The elements that are on both pages and stand elsewhere now. */
export function movedOn(page: Page, live: Page): Id[] {
	const before = listsOf(live);
	const there = (id: Id) => Object.hasOwn(live.els, id);
	return [...listsOf(page)].flatMap(([holder, ids]) => {
		const was = before.get(holder) ?? [];
		return [
			...ids.filter((id) => there(id) && !was.includes(id)),
			...outOfOrder(was, ids),
		];
	});
}

/** The page without an element and what is in it. */
export function without(page: Page, id: Id): Page {
	const left = (ids: readonly Id[]) => ids.filter((one) => one !== id);
	return {
		...page,
		main: left(page.main),
		side: left(page.side),
		els: Object.fromEntries(
			Object.entries(page.els).map(([key, el]) => [
				key,
				el.children ? { ...el, children: left(el.children) } : el,
			]),
		),
	};
}

/** The live page with the ids that the new one gives to the very same parts. */
export function renumbered(
	live: Page,
	page: Page,
): { live: Page; renumbered: Id[] } {
	const gone = Object.keys(live.els).filter(
		(id) => !Object.hasOwn(page.els, id),
	);
	const alone = ({ children, ...el }: El) => ({ el, holds: !!children });
	const now = new Map<Id, Id>();
	for (const [id, el] of Object.entries(page.els)) {
		if (Object.hasOwn(live.els, id)) continue;
		const was = gone.find(
			(one) => !now.has(one) && same(alone(live.els[one] as El), alone(el)),
		);
		if (was !== undefined) now.set(was, id);
	}
	const called = (id: Id) => now.get(id) ?? id;
	const all = (ids: readonly Id[]) => ids.map(called);
	return {
		renumbered: [...now.values()],
		live: {
			...live,
			main: all(live.main),
			side: all(live.side),
			els: Object.fromEntries(
				Object.entries(live.els).map(([id, el]) => [
					called(id),
					el.children ? { ...el, children: all(el.children) } : el,
				]),
			),
		},
	};
}

/** The queries that an element goes by, each at the place where it names it. */
export function readsOf(
	el: unknown,
	{ queries }: Pick<SpaceDef, "queries">,
): Map<string, Id> {
	const reads = new Map<string, Id>();
	const walk = (value: unknown, at: Place) => {
		if (typeof value === "string") {
			if (Object.hasOwn(queries, value)) reads.set(at.join("/"), value);
			let n = 0;
			for (const [, id = ""] of value.matchAll(/\/data\/([a-z][a-z0-9_]*)\//g))
				if (Object.hasOwn(queries, id)) reads.set(`${at.join("/")}#${n++}`, id);
		} else if (isHeld(value))
			for (const key of Object.keys(value)) walk(value[key], [...at, key]);
	};
	walk(el, []);
	return reads;
}
