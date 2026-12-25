import { sentBy } from "../sent.ts";
import type { El, Id, SourceInfo, SpaceDef } from "../types.ts";
import { readings } from "./disclosure.ts";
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

/** The data this particular part consumes, including a part for the owner alone.
 * Isolate it so a neighbouring table cannot mask a field added to it. */
function readBy({ el, def }: Part) {
	// The page decides when to show it; that condition is not data handed to the part.
	const { children: _children, visible: _visible, ...one } = el;
	return sentBy({
		...def,
		pages: [
			{ id: "page", name: "", main: ["part"], side: [], els: { part: one } },
		],
	});
}

export function readTexts(
	part: string,
	now: Part,
	was: Part | undefined,
	sources: Readonly<Record<Id, SourceInfo>>,
	say: Say,
): string[] {
	const next = readBy(now),
		before = was ? readBy(was) : [];
	const more = readings(next, before, now.def, was?.def, sources, say, "part");
	const less =
		was && (was.el.type === "Custom" || now.el.type === was.el.type)
			? readings(before, next, was.def, undefined, sources, say, "removed")
			: [];
	const told = (words: string, what: string[]) =>
		what.length ? [fill(words, { form: part, queries: what.join("; ") })] : [];
	return [
		...told(
			was
				? say("“{form}” now reads: {queries}")
				: say("“{form}” reads: {queries}"),
			more,
		),
		...told(say("“{form}” does not read any more: {queries}"), less),
	];
}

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
