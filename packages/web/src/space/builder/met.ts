import { inRow } from "../rules/paths.ts";
import type { El, Id, Page, Query, SpaceDef, VisibleWhen } from "../types.ts";
import { outOfOrder } from "./compare.ts";
import { idsIn } from "./draw-seen.ts";
import { same } from "./fitness.ts";

/**
 * The parts of a page as he meets them: whether, when, where and how often. It is the same for a part
 * in however many boxes, so two pages are compared by what he would find and not by how it is nested.
 */

/** Whom the conditions let see it. */
type Who = "all" | "alone" | "others" | "nobody";
export interface Met {
	who: Who;
	/** What else has to hold for it to be there; empty for always. */
	times: string;
	/** For the rows of which queries it stands there, and which of them; empty for once. */
	rows: string;
	/** The column, and what he opens to come to it. */
	behind: string;
	/** The boxes that set it out beside others. */
	laid: string;
}

/** What only arranges others: nothing has to be opened to see what is in it. */
const isPlain = ({ type }: El): boolean =>
	type === "Stack" || type === "Grid" || type === "Section";

/** What a query asks, whatever it is called. */
export const askedBy = ({ name: _name, ...query }: Query) => query;

const onlyWho = ({ $state, ...test }: VisibleWhen): Who | undefined => {
	if ($state !== "/me/owner") return undefined;
	const his = "eq" in test ? test.eq === true : "ne" in test && !test.ne;
	return his ? "alone" : "others";
};
/** A condition by what it asks, so that another name for the same question is no other condition. */
function testOf({ $state, ...test }: VisibleWhen, { queries }: SpaceDef) {
	const row = inRow($state);
	// Which rows there are is told of what repeats.
	if (row) return [row.item, test];
	const [, top, id = "", ...rest] = $state.split("/");
	const query = top === "data" ? queries[id] : undefined;
	return query ? [askedBy(query), rest, test] : [$state, test];
}
/** Whether a test tells nothing beside another: the same number, compared the same way, with a wider bound. */
function isCovered(one: readonly unknown[], other: readonly unknown[]) {
	const [[how, bound] = []] = Object.entries(one.at(-1) ?? {});
	const [[way, nearer] = []] = Object.entries(other.at(-1) ?? {});
	if (how !== way || !same(one.slice(0, -1), other.slice(0, -1))) return false;
	if (typeof bound !== "number" || typeof nearer !== "number") return false;
	if (how === "lt" || how === "lte") return nearer < bound;
	return (how === "gt" || how === "gte") && nearer > bound;
}
const listed = (all: readonly unknown[]): string =>
	[...new Set(all.map((one) => JSON.stringify(one)))].sort().join();

/** What each tab is known by on both pages: its name, or the two names of one that has another name now. */
function tabsOf({ props }: El, other: El | undefined): string[] {
	const names = props.names as string[];
	const were = other?.type === "Tabs" ? (other.props.names as string[]) : names;
	return names.map((name, n) => {
		const was = were[n];
		return was === undefined || were.includes(name) || names.includes(was)
			? name
			: [name, was].sort().join("/");
	});
}

/** The parts of a page that hold no others, in its order. `other`: the page it is compared with. */
export function metOn(
	page: Page,
	def: SpaceDef,
	other: Page | undefined,
): ReadonlyMap<Id, Met> {
	const met = new Map<Id, Met>();
	const walk = (
		ids: readonly Id[],
		behind: string,
		around: readonly Id[],
		tabs?: readonly string[],
	) => {
		for (const [n, id] of ids.entries()) {
			const el = page.els[id];
			if (!el) continue;
			const to = tabs ? `${behind}:${tabs[n]}` : behind;
			if (el.children) {
				walk(
					el.children,
					isPlain(el) ? to : `${to}/${id}`,
					[...around, id],
					el.type === "Tabs" ? tabsOf(el, other?.els[id]) : undefined,
				);
				continue;
			}
			const boxes = around.flatMap((id) => page.els[id] ?? []);
			const visible = [...boxes, el].flatMap(({ visible }) => visible ?? []);
			const who = new Set(visible.flatMap((one) => onlyWho(one) ?? []));
			const tests = visible.flatMap((one) =>
				onlyWho(one) ? [] : [testOf(one, def)],
			);
			met.set(id, {
				who: who.size > 1 ? "nobody" : ([...who][0] ?? "all"),
				times: listed(
					tests.filter((one) => !tests.some((other) => isCovered(one, other))),
				),
				rows: listed(
					boxes.flatMap(({ repeat }) => {
						const query = repeat && def.queries[repeat.query];
						return query ? [[askedBy(query), repeat.where ?? []]] : [];
					}),
				),
				behind: to,
				laid: around
					.filter((id) => {
						const box = page.els[id];
						// A heading that is new, or gone, is told of itself.
						return (
							box &&
							isPlain(box) &&
							(box.type !== "Section" || other?.els[id]?.type === "Section")
						);
					})
					.join("/"),
			});
		}
	};
	walk(page.main, "main", []);
	walk(page.side, "side", []);
	return met;
}

export type When =
	| "at"
	| "other"
	| "always"
	| "alone"
	| "others"
	| "nobody"
	| "shared";
const ALWAYS: Pick<Met, "who" | "times"> = { who: "all", times: "" };
const isHis = ({ who }: Pick<Met, "who">) => who === "all" || who === "alone";

/** Which words there are for when, and by whom, a part is seen now; none if it is as before. */
export function whenOf(
	now: Met,
	was: Pick<Met, "who" | "times"> = ALWAYS,
): When[] {
	const { who, times } = now;
	const back = who === "all" && !isHis(was);
	return [
		...(who === "all" || who === was.who ? [] : [who]),
		...(who === "nobody" || (times === was.times && !back)
			? []
			: times
				? [was.times ? ("other" as const) : ("at" as const)]
				: isHis(now)
					? ["always" as const]
					: []),
		...(was.who === "alone" && who === "all" ? ["shared" as const] : []),
	];
}

/**
 * The parts on both pages that stand elsewhere now: `moved`, the fewest that explain it; and `laid`,
 * which only stand in another box in the very same place.
 */
export function elsewhere(
	met: ReadonlyMap<Id, Met>,
	before: ReadonlyMap<Id, Met>,
): { moved: Id[]; laid: Id[] } {
	const columns = (all: ReadonlyMap<Id, Met>) =>
		["main", "side"].map((column) =>
			[...all].flatMap(([id, { behind }]) =>
				behind.startsWith(column) ? id : [],
			),
		);
	const were = columns(before);
	const turned = new Set(
		columns(met).flatMap((ids, n) => outOfOrder(were[n] ?? [], ids)),
	);
	const both = [...met].flatMap(([id, now]) => {
		const was = before.get(id);
		return was
			? [{ id, now, was, moved: turned.has(id) || now.behind !== was.behind }]
			: [];
	});
	return {
		moved: both.flatMap(({ id, moved }) => (moved ? id : [])),
		laid: both.flatMap(({ id, now, was, moved }) =>
			!moved && now.laid !== was.laid ? id : [],
		),
	};
}

/** The parts in a box that hold no others. */
export const partsIn = (page: Page, id: Id): Id[] =>
	idsIn(page, page.els[id]?.children ?? []).filter(
		(id) => page.els[id] && !page.els[id].children,
	);
export const sameParts = (one: readonly Id[], other: readonly Id[]): boolean =>
	same([...one].sort(), [...other].sort());
