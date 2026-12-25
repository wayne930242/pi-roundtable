import { PARTS, type Prop } from "./catalog.ts";
import { sourceOf } from "./rules/queries.ts";
import type {
	El,
	Id,
	Page,
	PartProps,
	PartType,
	Press,
	Query,
	SpaceDef,
	Where,
} from "./types.ts";

/** Presses that only open something on the page, which does them by itself for anyone who reads it. */
export const OPENS: ReadonlySet<Press["do"]> = new Set(["set", "page"]);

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

/** Kinds a reader can add on this page of the shared definition. */
export const entryKinds = (page: Page): Id[] =>
	placed(page).flatMap((el) => {
		if (isPart("Entry")(el)) return el.props.kinds;
		return isPart("Custom")(el) ? (el.props.adds ?? []) : [];
	});

/** Every element of one part in the whole Space. */
export const partsOf = <T extends PartType>(
	{ pages }: Pick<SpaceDef, "pages">,
	type: T,
): Placed<T>[] => pages.flatMap(placed).filter(isPart(type));

/** The conditions on rows that go by this place of the pages. */
export const readersOf = (pages: readonly Page[], at: string): Where[] =>
	pages
		.flatMap((page) => Object.values(page.els))
		.flatMap(({ props, repeat }) => [
			...((props.where as Where[] | undefined) ?? []),
			...(repeat?.where ?? []),
		])
		.filter((where) => where.at === at);

/** The sources whose numbers a query rests on. */
export const sourcesOfQuery = (query: Query | undefined): Id[] =>
	[query?.from, query?.onDays?.from].flatMap(
		(from = "") => sourceOf(from)?.source ?? [],
	);

/** The source that a control of this element asks again. */
export function refreshOf(el: El): Id | undefined {
	if (isPart("Numbers")(el)) return el.props.refresh;
	const press = el.on?.press;
	return press?.do === "refresh" ? press.source : undefined;
}

/** The host's sources a Space shows numbers of, or asks again on a press. */
export const sourcesOf = (def: SpaceDef): Set<Id> =>
	new Set([
		...Object.values(def.queries).flatMap(sourcesOfQuery),
		...def.pages.flatMap(placed).flatMap((el) => refreshOf(el) ?? []),
	]);

const READS = /\$\{\/data\/([a-z0-9_]+)\//g;

/** The queries whose answers an element shows. */
export function queriesOf({ type, props, repeat }: El): Set<Id> {
	const known: Readonly<Record<string, Prop>> = PARTS[type].props;
	const read = Object.entries(props).flatMap(([key, value]): unknown[] => {
		const prop = known[key];
		if (prop?.is === "query") return [value];
		if (prop?.is === "list" && prop.of.is === "query") return value as Id[];
		if (typeof value !== "object" || value === null) return [];
		const { $state, $template } = value as Record<string, unknown>;
		const text = $template ?? ($state && `\${${$state}}`);
		return typeof text === "string"
			? [...text.matchAll(READS)].map(([, id]) => id)
			: [];
	});
	return new Set(
		[...read, repeat?.query].filter((id) => typeof id === "string"),
	);
}

/** Whether a chart of the Space offers this query over so many days. */
export const offersDays = (def: SpaceDef, query: Id, days: number): boolean =>
	partsOf(def, "Chart").some(
		({ props }) => props.query === query && props.ranges?.includes(days),
	);
