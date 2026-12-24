import type { Id, SpaceDef } from "../../src/space/types.ts";
import { liveFields } from "./typed.ts";
import type { Words } from "./words.ts";

/** Words he typed into a field that is not on the page any more. */
export interface LeftWords {
	el: Id;
	kind: Id;
	field: Id;
	text: string;
}

/** The fields of a kind that an element of this version offers to type in. */
function offered(def: SpaceDef, el: Id, kindId: Id): ReadonlySet<Id> {
	const part = def.pages.map((page) => page.els[el]).find(Boolean);
	const kind = def.kinds.find((one) => one.id === kindId && !one.retired);
	if (!part || !kind) return new Set();
	const { kinds, query, text } = part.props as {
		kinds?: Id[];
		query?: Id;
		text?: Id;
	};
	const live = liveFields(kind).map(({ id }) => id);
	if (part.type === "Entry" && kinds?.includes(kindId)) return new Set(live);
	if (part.type === "List" && def.queries[query ?? ""]?.from === kindId)
		return new Set(live.filter((id) => id === text));
	return new Set();
}

export const leftIn = (words: Words, def: SpaceDef): LeftWords[] =>
	words.kinds().flatMap((kind) => {
		const fields = offered(def, words.el, kind);
		return Object.entries(words.typed(kind)).flatMap(([field, value]) =>
			typeof value === "string" && value.trim() && !fields.has(field)
				? [{ el: words.el, kind, field, text: value }]
				: [],
		);
	});
