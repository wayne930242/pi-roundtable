import { answerHead } from "../answers.ts";
import type { El, Id, SourceInfo, SpaceDef } from "../types.ts";
import { Names } from "./names.ts";
import { fill, type Say } from "./say.ts";

/** Where a part has what these texts are about. */
export const FORM_PLACES = ["kinds", "adds", "changes", "reads"].map(
	(key) => `props/${key}`,
);

interface Part {
	el: El;
	def: SpaceDef;
}

/** What a part records under this name, or what it records more and less than it did. */
export function formTexts(
	form: string,
	now: Part,
	was: Part | undefined,
	say: Say,
): string[] {
	const nameOf = (id: Id) =>
		[...now.def.kinds, ...(was?.def.kinds ?? [])].find((kind) => kind.id === id)
			?.name ?? id;
	const kinds = writtenBy(now);
	const before = was ? writtenBy(was) : [];
	const told = (words: string, ids: readonly Id[]) =>
		ids.length
			? [fill(words, { form, kinds: Names.quoted(ids.map(nameOf), say) })]
			: [];
	return [
		...told(
			was
				? say("“{form}” records this too: {kinds}")
				: say("“{form}” records: {kinds}"),
			kinds.filter((id) => !before.includes(id)),
		),
		...told(
			say("“{form}” does not record any more: {kinds}"),
			before.filter((id) => !kinds.includes(id)),
		),
	];
}

/** What a custom part is given to read, or what more and less than it was: its drawing tells none of it. */
export function readTexts(
	part: string,
	now: Part,
	was: Part | undefined,
	sources: Readonly<Record<Id, SourceInfo>>,
	say: Say,
): string[] {
	const [reads, before] = [readBy(now), was ? readBy(was) : []];
	const nameIn =
		({ def }: Part) =>
		(id: Id) => {
			const query = def.queries[id];
			return query ? answerHead(def, query, sources).name : id;
		};
	const told = (words: string, queries: readonly string[]) =>
		queries.length
			? [
					fill(words, {
						form: part,
						queries: Names.quoted([...new Set(queries)], say),
					}),
				]
			: [];
	return [
		...told(
			was
				? say("“{form}” reads this too: {queries}")
				: say("“{form}” reads: {queries}"),
			reads.filter((id) => !before.includes(id)).map(nameIn(now)),
		),
		...told(
			say("“{form}” does not read any more: {queries}"),
			before.filter((id) => !reads.includes(id)).map(nameIn(was ?? now)),
		),
	];
}
const readBy = ({ el: { type, props } }: Part): Id[] =>
	type === "Custom" ? (props.reads as Id[]) : [];

/** The kinds that a part makes or changes records of. */
function writtenBy({ el: { type, props }, def: { queries } }: Part): Id[] {
	const { kinds, adds, changes, add, query } = props as {
		kinds?: Id[];
		adds?: Id[];
		changes?: Id[];
		add?: boolean;
		query?: Id;
	};
	if (type === "Entry") return kinds ?? [];
	if (type === "Custom")
		return [...new Set([...(adds ?? []), ...(changes ?? [])])];
	const from = type === "List" && add ? queries[query ?? ""]?.from : undefined;
	return from === undefined ? [] : [from];
}
