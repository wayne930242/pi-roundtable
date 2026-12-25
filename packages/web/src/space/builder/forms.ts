import { answerHead } from "../answers.ts";
import { sourceOf } from "../rules/queries.ts";
import type { El, Id, Query, SourceInfo, SpaceDef } from "../types.ts";
import { readsOf, swapsOf } from "./compare.ts";
import { same } from "./fitness.ts";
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
	const more: string[] = [];
	const less: string[] = [];
	if (was) {
		const pairs = swapsOf(readsOf(was.el, was.def), readsOf(now.el, now.def));
		for (const pair of pairs) {
			const a = was.def.queries[pair.was],
				b = now.def.queries[pair.now];
			if (!a || !b) continue;
			for (const [before, after] of [
				[a.from, b.from],
				[a.onDays?.from, b.onDays?.from],
			] as const) {
				if (before !== after) {
					if (before) less.push(origin(was.def, before, sources));
					if (after) more.push(origin(now.def, after, sources));
				} else if (before && (now.el.type === "Custom" || !same(a, b))) {
					const old = fields(was.def, before, a),
						next = fields(now.def, before, b);
					const names = (
						def: SpaceDef,
						left: Map<string, string>,
						right: Map<string, string>,
					) =>
						[...left].flatMap(([id, name]) =>
							right.get(id) === name
								? []
								: [`${origin(def, before, sources)} · ${name}`],
						);
					more.push(...names(now.def, next, old));
					less.push(...names(was.def, old, next));
				}
			}
		}
	}
	return [
		...told(say("“{form}” reads this too: {queries}"), more),
		...told(say("“{form}” does not read any more: {queries}"), less),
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
function origin(
	def: SpaceDef,
	from: Id,
	sources: Readonly<Record<Id, SourceInfo>>,
): string {
	const ref = sourceOf(from);
	if (!ref) return def.kinds.find((k) => k.id === from)?.name ?? from;
	const source = sources[ref.source];
	return `${source?.name ?? ref.source} · ${source?.series[ref.series]?.name ?? ref.series}`;
}
function fields(def: SpaceDef, from: Id, q: Query) {
	const kind = def.kinds.find((k) => k.id === from);
	const used = new Set([
		q.of,
		...[...(q.all ?? []), ...(q.any ?? []), ...(q.onDays?.all ?? [])].map(
			(c) => c.f,
		),
	]);
	const rows = q.from === from && (q.pick === "rows" || q.pick === "last");
	const names = new Map<string, string>();
	for (const f of kind?.fields ?? [])
		if (!f.retired) {
			if (rows || used.has(f.id)) names.set(f.id, f.name);
			if (f.id === q.of) names.set("of", f.name);
		}
	return names;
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
