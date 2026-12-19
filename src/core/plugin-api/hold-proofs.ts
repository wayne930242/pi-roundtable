import type { ClassedHold } from "./holds.ts";

/** A union of class names can hide a second rule or a failed lookup. */
export const singleHoldRule = new WeakMap<ClassedHold, string>();

/** The principals every list names, in the first list's order; undefined when there are no lists. */
export function commonApprovers(
	lists: readonly (readonly string[] | undefined)[],
): readonly string[] | undefined {
	const named = lists.filter((list): list is readonly string[] => !!list);
	const [first, ...rest] = named;
	if (!first) return undefined;
	return first.filter((id) => rest.every((list) => list.includes(id)));
}
