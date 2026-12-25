import { PARTS, type Prop } from "../catalog.ts";
import type { El, Id, Page, SpaceDef } from "../types.ts";
import { same } from "./fitness.ts";

/** How two definitions differ, place by place. */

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

/** What an element is beside its place, its conditions, its rows and its press, which have words of their own. */
export function restOf({
	children: _c,
	visible: _v,
	repeat: _r,
	on,
	...el
}: El): object {
	const { press: _p, ...others } = on ?? {};
	return { ...el, ...(Object.keys(others).length && { on: others }) };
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
	now = new Map<Id, Id>(),
): Page {
	const gone = Object.keys(live.els).filter(
		(id) => !Object.hasOwn(page.els, id),
	);
	if (!gone.length) return live;
	const alone = ({ children, ...el }: El) => ({ el, holds: !!children });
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
		...live,
		main: all(live.main),
		side: all(live.side),
		els: Object.fromEntries(
			Object.entries(live.els).map(([id, el]) => [
				called(id),
				el.children ? { ...el, children: all(el.children) } : el,
			]),
		),
	};
}

/** The queries whose answers a part shows or hands on, each at the place where it names it. */
export function readsOf(
	{ type, props, on }: El,
	{ queries }: Pick<SpaceDef, "queries">,
): Map<string, Id> {
	const reads = new Map<string, Id>();
	const add = (at: Place, id: unknown) => {
		if (typeof id === "string" && Object.hasOwn(queries, id))
			reads.set(at.join("/"), id);
	};
	const known: Readonly<Record<string, Prop>> = PARTS[type].props;
	for (const [key, value] of Object.entries(props)) {
		const prop = known[key];
		if (prop?.is === "query") add(["props", key], value);
		if (prop?.is === "list" && prop.of.is === "query")
			for (const [n, id] of (value as Id[]).entries())
				add(["props", key, n], id);
	}
	const press = on?.press;
	if (press?.do === "task")
		for (const [n, id] of press.reads.entries())
			add(["on", "press", "reads", n], id);
	// What is bound names its query in a path.
	const walk = (value: unknown, at: Place) => {
		if (typeof value === "string") {
			let n = 0;
			for (const [, id] of value.matchAll(/\/data\/([a-z][a-z0-9_]*)\//g))
				add([...at.slice(0, -1), `${at.at(-1)}#${n++}`], id);
		} else if (isHeld(value))
			for (const key of Object.keys(value)) walk(value[key], [...at, key]);
	};
	walk({ props }, []);
	return reads;
}

/**
 * The queries that an element goes by now in place of those it went by, each with the other. In a
 * list that is only longer, shorter or in another order, none took the place of another.
 */
export function swapsOf(
	before: ReadonlyMap<string, Id>,
	now: ReadonlyMap<string, Id>,
): { place: string; now: Id; was: Id }[] {
	const list = (place: string) => place.replace(/[/#]\d+$/, "");
	const inList = (reads: ReadonlyMap<string, Id>, place: string) =>
		[...reads].flatMap(([one, id]) => (list(one) === list(place) ? id : []));
	return [...now].flatMap(([place, id]) => {
		const [had, has] = [inList(before, place), inList(now, place)];
		const then = before.get(place);
		const was = had.includes(id)
			? id
			: then !== undefined && !has.includes(then)
				? then
				: undefined;
		return was === undefined ? [] : [{ place, now: id, was }];
	});
}
