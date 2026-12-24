import { sourceOf } from "./rules/queries.ts";
import type { El, Id, Page, PartProps, PartType, SpaceDef } from "./types.ts";

/** An element of one part, with the props its catalog entry gives it. A checked definition is meant. */
export type Placed<T extends PartType> = El & {
	type: T;
	props: PartProps[T];
};

/** The elements of a page as it is read: down `main`, then down `side`, each before its children. */
export function placed(page: Page): El[] {
	const found: El[] = [];
	const walk = (ids: readonly Id[]) => {
		for (const id of ids) {
			const el = page.els[id];
			if (!el) continue;
			found.push(el);
			walk(el.children ?? []);
		}
	};
	walk(page.main);
	walk(page.side);
	return found;
}
export const isPart =
	<T extends PartType>(type: T) =>
	(el: El): el is Placed<T> =>
		el.type === type;

/** Every element of one part in the whole Space. */
export const partsOf = <T extends PartType>(
	{ pages }: Pick<SpaceDef, "pages">,
	type: T,
): Placed<T>[] => pages.flatMap(placed).filter(isPart(type));

/** The host's sources a Space shows numbers of, or asks again on a press. */
export const sourcesOf = (def: SpaceDef): Set<Id> =>
	new Set([
		...Object.values(def.queries).flatMap(({ from, onDays }) =>
			[from, onDays?.from ?? ""].flatMap(
				(from) => sourceOf(from)?.source ?? [],
			),
		),
		...partsOf(def, "Numbers").flatMap(({ props }) => props.refresh ?? []),
		...partsOf(def, "Button").flatMap(({ on }) =>
			on?.press?.do === "refresh" ? on.press.source : [],
		),
	]);

/** Whether a chart of the Space offers this query over so many days. */
export const offersDays = (def: SpaceDef, query: Id, days: number): boolean =>
	partsOf(def, "Chart").some(
		({ props }) => props.query === query && props.ranges?.includes(days),
	);
