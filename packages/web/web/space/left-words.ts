import { partsOf } from "../../src/space/parts.ts";
import type { Id, Kind, SpaceDef, SpaceState } from "../../src/space/types.ts";
import type { Correction } from "./correction.ts";
import { beyond, liveFields, type Typed } from "./typed.ts";
import type { Aside, Words } from "./words.ts";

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

/** All of the words; of an entry or a change without any, what kind of record it is. */
const textOf = (typed: Typed, kind: Kind | undefined): string =>
	Object.values(beyond(typed, [])).join("\n") || (kind?.name ?? "");

/** What is left of one part's words. `may`: the lines for a new one are there for him. */
export const leftIn = (
	words: Words,
	def: SpaceDef,
	may: boolean,
	ask: (beside?: Aside) => void,
): LeftWords[] => [
	...words.kinds().flatMap((kind) => {
		const fields = offered(def, words.el, kind, may);
		const typed = words.typed(kind);
		const key = `${words.el}/${kind}`;
		if (words.doubt?.kind === kind)
			return fields.size || words.sending
				? []
				: [
						{
							key,
							text: textOf(
								typed,
								def.kinds.find(({ id }) => id === kind),
							),
							ask: () => ask(),
							letGo: () => words.letGo(true),
						},
					];
		return Object.entries(beyond(typed, fields)).map(([field, value]) => ({
			key: `${key}/${field}`,
			text: `${value}`,
			letGo: () => words.drop(kind, field),
		}));
	}),
	...words.beside.map((one) => {
		const text = textOf(
			one.typed,
			def.kinds.find(({ id }) => id === one.kind),
		);
		return {
			key: `${words.el}/${one.kind}/${one.doubt?.requestId ?? ""}/${text}`,
			text,
			...(one.doubt && { ask: () => ask(one) }),
			letGo: () => words.dropBeside(one),
		};
	}),
];

/** The records a table of this version opens for him; none while that is not known. */
export function reachable(
	def: SpaceDef,
	answers: SpaceState["data"],
	may: boolean,
): ReadonlySet<string> | undefined {
	const queries = partsOf(def, "Table").flatMap(({ props }) => props.queries);
	if (!may) return new Set();
	if (queries.some((query) => !answers[query])) return undefined;
	return new Set(
		queries.flatMap((query) => answers[query]?.rows.map(({ id }) => id) ?? []),
	);
}

/** What is left of a change of one record: all of it, or the words for fields its sheet has no more. */
export function leftOf(
	words: Correction,
	reach: ReadonlySet<string> | undefined,
	ask: () => void,
): LeftWords[] {
	const { id, typed, doubt } = words;
	const beside = words.beside.map((one) => {
		const text = textOf(one.typed, words.kind);
		return {
			key: `${id}/${one.doubt?.body.requestId ?? ""}/${text}`,
			text,
			...(one.doubt && { ask: () => void words.askBeside(one) }),
			letGo: () => words.dropBeside(one),
		};
	});
	if (!reach || !words.begun || words.shown || words.busy) return beside;
	if (!reach.has(id))
		return [
			...beside,
			{
				key: id,
				text: textOf(typed, words.kind),
				...(doubt && { ask }),
				letGo: () => words.letGo(),
			},
		];
	if (doubt) return beside;
	const live = words.kind ? liveFields(words.kind).map(({ id }) => id) : [];
	return [
		...beside,
		...Object.entries(beyond(typed, live)).map(([field, value]) => ({
			key: `${id}/${field}`,
			text: `${value}`,
			letGo: () => words.drop(field),
		})),
	];
}
