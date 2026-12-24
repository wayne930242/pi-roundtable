import { inRow } from "../rules/paths.ts";
import type { El, Id, Page, QueryRow, SpaceState } from "../types.ts";

/** Which parts of a page he sees at once, and which stand behind a press or a condition. */

/** How many rows of what repeats are drawn. */
const ROWS = 3;

/** The value at a path, as the renderer reads it; undefined for what is not there. */
function valueAt(path: string, state: SpaceState, row?: QueryRow): unknown {
	const item = inRow(path)?.item.split("/");
	const steps = item ?? path.slice(1).split("/");
	return steps.reduce<unknown>(
		(value, key) =>
			value !== null && typeof value === "object" && Object.hasOwn(value, key)
				? (value as Record<string, unknown>)[key]
				: undefined,
		item ? row : state,
	);
}

/** Whether an element is on the page while it holds these answers. The renderer decides the same way. */
export function isSeen(
	{ visible }: El,
	state: SpaceState,
	row?: QueryRow,
): boolean {
	if (!visible) return true;
	const value = valueAt(visible.$state, state, row);
	if ("eq" in visible) return value === visible.eq;
	if ("ne" in visible) return value !== visible.ne;
	if (typeof value !== "number") return false;
	if ("gt" in visible) return value > visible.gt;
	if ("gte" in visible) return value >= visible.gte;
	return "lt" in visible ? value < visible.lt : value <= visible.lte;
}

/** The rows for each of which an element's children are drawn; one without a row where nothing repeats. */
export function rowsOf(
	{ repeat }: El,
	state: SpaceState,
	row?: QueryRow,
): readonly (QueryRow | undefined)[] {
	if (!repeat) return [row];
	const rows = state.data[repeat.query]?.rows.slice(0, ROWS) ?? [];
	return rows.length ? rows : [undefined];
}

/** These elements and all in them, each before its children. */
export const idsIn = (page: Page, ids: readonly Id[]): Id[] =>
	ids.flatMap((id) => [id, ...idsIn(page, page.els[id]?.children ?? [])]);

/** The elements that no condition keeps off the page, in any of the rows. What is folded away counts. */
export function seenOn(page: Page, state: SpaceState): ReadonlySet<Id> {
	const seen = new Set<Id>();
	const walk = (ids: readonly Id[], row?: QueryRow) => {
		for (const id of ids) {
			const el = page.els[id];
			if (!el || !isSeen(el, state, row)) continue;
			seen.add(id);
			for (const one of rowsOf(el, state, row)) walk(el.children ?? [], one);
		}
	};
	walk([...page.main, ...page.side]);
	return seen;
}

/** Whether what an element holds shows only once he presses it. */
export const isFolded = ({ type, props }: El): boolean =>
	type === "Dialog" || (type === "Fold" && !props.open);
