import type {
	El,
	Id,
	PartType,
	SpaceDef,
	Where,
} from "../../../../src/space/types.ts";

/** What a part has to know of the definition around it, which its own props do not tell. */

export function elOf(def: SpaceDef | undefined, id: Id): El | undefined {
	for (const page of def?.pages ?? [])
		if (Object.hasOwn(page.els, id)) return page.els[id];
	return undefined;
}

export const childrenOf = (def: SpaceDef | undefined, id: Id): El[] =>
	(elOf(def, id)?.children ?? []).flatMap((child) => elOf(def, child) ?? []);

/** The conditions that read this place of the page. */
export const readers = (def: SpaceDef | undefined, at: string): Where[] =>
	(def?.pages ?? [])
		.flatMap((page) => Object.values(page.els))
		.flatMap(({ props, repeat }) => [
			...((props.where as Where[] | undefined) ?? []),
			...(repeat?.where ?? []),
		])
		.filter((where) => where.at === at);

const FIELDS: ReadonlySet<PartType> = new Set([
	"TextField",
	"NumberField",
	"Choice",
	"Toggle",
]);
export const isField = ({ type }: El): boolean => FIELDS.has(type);
