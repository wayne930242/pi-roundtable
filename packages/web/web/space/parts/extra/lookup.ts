import type {
	El,
	Id,
	PartType,
	SpaceDef,
} from "../../../../src/space/types.ts";

/** What a part has to know of the definition around it, which its own props do not tell. */

export function elOf(def: SpaceDef | undefined, id: Id): El | undefined {
	for (const page of def?.pages ?? [])
		if (Object.hasOwn(page.els, id)) return page.els[id];
	return undefined;
}

export const childrenOf = (def: SpaceDef | undefined, id: Id): El[] =>
	(elOf(def, id)?.children ?? []).flatMap((child) => elOf(def, child) ?? []);

const FIELDS: ReadonlySet<PartType> = new Set([
	"TextField",
	"NumberField",
	"Choice",
	"Toggle",
]);
export const isField = ({ type }: El): boolean => FIELDS.has(type);
