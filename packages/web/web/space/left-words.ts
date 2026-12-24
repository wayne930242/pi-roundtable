import type { Id, SpaceDef } from "../../src/space/types.ts";
import { liveFields, type Typed } from "./typed.ts";
import type { Words } from "./words.ts";

/** Words of his that no field on the page shows any more, and what he can do with them. */
export interface LeftWords {
	key: string;
	text: string;
	/** Whether they were saved is not known: this asks. */
	ask?: () => void;
	letGo(): void;
}

/** The fields of a kind that an element of this version offers to type in. */
function offered(
	def: SpaceDef,
	el: Id,
	kindId: Id,
	may: boolean,
): ReadonlySet<Id> {
	const part = def.pages.map((page) => page.els[el]).find(Boolean);
	const kind = def.kinds.find((one) => one.id === kindId && !one.retired);
	if (!part || !kind) return new Set();
	const { kinds, query, text, add } = part.props as {
		kinds?: Id[];
		query?: Id;
		text?: Id;
		add?: boolean;
	};
	const live = liveFields(kind).map(({ id }) => id);
	if (part.type === "Entry" && kinds?.includes(kindId)) return new Set(live);
	if (
		part.type === "List" &&
		add &&
		may &&
		def.queries[query ?? ""]?.from === kindId
	)
		return new Set(live.filter((id) => id === text));
	return new Set();
}

export const textOf = (typed: Typed): string =>
	Object.values(typed)
		.filter((value) => typeof value === "string" && value.trim())
		.join("\n");

/** What is left of one part's words. `may`: the lines for a new one are there for him. */
export const leftIn = (
	words: Words,
	def: SpaceDef,
	may: boolean,
	ask: () => void,
): LeftWords[] =>
	words.kinds().flatMap((kind) => {
		const fields = offered(def, words.el, kind, may);
		const typed = words.typed(kind);
		const key = `${words.el}/${kind}`;
		if (words.doubt?.kind === kind)
			return fields.size || words.sending
				? []
				: [{ key, text: textOf(typed), ask, letGo: () => words.letGo() }];
		return Object.entries(typed).flatMap(([field, value]) =>
			typeof value === "string" && value.trim() && !fields.has(field)
				? [
						{
							key: `${key}/${field}`,
							text: value,
							letGo: () => words.drop(kind, field),
						},
					]
				: [],
		);
	});
