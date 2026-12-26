import { SERIES_FIELD } from "./catalog.ts";
import { showFields } from "./rules/kinds.ts";
import { sourceOf } from "./rules/queries.ts";
import type {
	Cond,
	Field,
	Kind,
	NumberLook,
	Query,
	QueryAnswer,
	QueryRow,
	SourceInfo,
	SpaceDef,
	Vals,
} from "./types.ts";

/** How values read, the same for real records and samples. */

export const NOTHING = "—";

export interface NumberWords {
	/** Hours and minutes in the reader's language; `6 h 48 min` unless given. */
	time?: (hours: number, minutes: number) => string;
}
const plainTime = (hours: number, minutes: number) =>
	[hours && `${hours} h`, (minutes || !hours) && `${minutes} min`]
		.filter(Boolean)
		.join(" ");

/** A number without its unit. `digits` rounds one that was worked out, such as an average. */
export function numberText(
	value: number,
	look: { as?: NumberLook; digits?: number } & NumberWords = {},
): string {
	if (look.as === "minutes") {
		const all = Math.abs(Math.round(value));
		const text = (look.time ?? plainTime)(Math.floor(all / 60), all % 60);
		return value < 0 && all > 0 ? `-${text}` : text;
	}
	return value.toLocaleString("en-US", {
		maximumFractionDigits: look.digits ?? 10,
	});
}

/** The digits an average of this field is told with: as fine as its step, else one. */
export const digitsOf = (field: Field | undefined): number =>
	field?.step === undefined
		? 1
		: (/\.(\d+)$/.exec(field.step.toFixed(10).replace(/0+$/, ""))?.[1]
				?.length ?? 0);

export function valueText(
	field: Field,
	value: Vals[string] | undefined,
	words: NumberWords = {},
): string {
	if (value === undefined) return NOTHING;
	if (typeof value === "number")
		return numberText(value, { as: field.as, ...words });
	return typeof value === "string" ? value : value ? "✓" : NOTHING;
}

/** A record as its kind's `show` writes it. */
export function recordText(
	kind: Kind,
	vals: Vals,
	words: NumberWords = {},
): string {
	const ids = showFields(kind.show) ?? [];
	const parts = kind.show.split(/\{[^{}]*\}/);
	return parts
		.map((plain, index) => {
			const field = kind.fields.find((field) => field.id === ids[index]);
			return field
				? `${plain}${valueText(field, own(vals, field.id), words)}`
				: plain;
		})
		.join("");
}

const own = (vals: Vals, id: string) =>
	Object.hasOwn(vals, id) ? vals[id] : undefined;

/** Whether one record meets a condition, as `Cond` says. */
export function holds({ f, op, v }: Cond, vals: Vals): boolean {
	const value = own(vals, f) ?? (typeof v === "boolean" ? false : undefined);
	if (value === undefined) return false;
	if (op === "eq") return value === v;
	if (op === "ne") return value !== v;
	if (typeof value !== "number" || typeof v !== "number") return false;
	if (op === "gt") return value > v;
	if (op === "gte") return value >= v;
	if (op === "lt") return value < v;
	return value <= v;
}

export const isFlagged = (kind: Kind, vals: Vals): boolean =>
	kind.flag?.any.some((cond) => holds(cond, vals)) ?? false;

/** One record as a page gets it: a value of a field no longer in use stays behind. */
export function rowOf(
	kind: Kind,
	query: Query,
	record: {
		id: string;
		at: string;
		when: string;
		vals: Vals;
		version: number;
		by?: string;
	},
	words: NumberWords = {},
): QueryRow {
	const field = numberField(query, kind);
	const value = field && own(record.vals, field.id);
	return {
		id: record.id,
		kind: kind.id,
		at: record.at,
		when: record.when,
		text: recordText(kind, record.vals, words),
		value: typeof value === "number" ? value : null,
		vals: Object.fromEntries(
			Object.entries(record.vals).filter(([id]) =>
				kind.fields.some((field) => field.id === id && !field.retired),
			),
		),
		...(isFlagged(kind, record.vals) && { flag: true as const }),
		...(record.by !== undefined && { by: record.by }),
		version: record.version,
	};
}

/** The number a query reads: the one it names, else the first of its kind in use. */
export const numberField = (query: Query, kind: Kind): Field | undefined =>
	kind.fields.find((field) =>
		query.of
			? field.id === query.of
			: field.type === "number" && !field.retired,
	);

/** What an answer is called and how its number reads, before any record is looked at. */
export function answerHead(
	def: Pick<SpaceDef, "kinds">,
	query: Query,
	sources: Readonly<Record<string, SourceInfo>> = {},
): Pick<QueryAnswer, "name" | "unit" | "as"> {
	const ref = sourceOf(query.from);
	const series = ref && sources[ref.source]?.series[ref.series];
	const kind = def.kinds.find((kind) => kind.id === query.from);
	const field = kind && numberField(query, kind);
	const look =
		(query.daily ?? query.pick) === "count" ? undefined : (series ?? field);
	return {
		name:
			query.name ??
			series?.name ??
			(query.of && query.of !== SERIES_FIELD ? field?.name : undefined) ??
			kind?.name ??
			ref?.series ??
			query.from,
		...(look?.unit !== undefined && { unit: look.unit }),
		...(look?.as && { as: look.as }),
	};
}

/** The record behind an answer that is not `rows`: its number, and the newest record it rests on. */
export interface Worked {
	value: number | null;
	/** Of the newest record; for `last` it is that record. */
	at: string | null;
	when: string;
	text?: string;
}

/** An answer in words, from what was worked out. */
export function answerOf(
	head: Pick<QueryAnswer, "name" | "unit" | "as">,
	query: Query,
	field: Field | undefined,
	{ value, at, when, text }: Worked,
	words: NumberWords = {},
): QueryAnswer {
	const told =
		query.pick === "last"
			? text
			: value === null
				? undefined
				: numberText(value, { as: head.as, digits: digitsOf(field), ...words });
	return { ...head, value, text: told ?? NOTHING, at, when, rows: [] };
}
/** The answer that is `rows`, given newest first. */
export function rowsAnswer(
	head: Pick<QueryAnswer, "name" | "unit" | "as">,
	query: Query,
	rows: QueryRow[],
): QueryAnswer {
	const [newest] = rows;
	return {
		...head,
		value: null,
		text: NOTHING,
		at: newest?.at ?? null,
		when: newest?.when ?? "",
		rows: query.order === "old" ? rows.toReversed() : rows,
	};
}
/** One day's number of a source as a page gets it. */
export const seriesRow = (
	{ day, value, when }: { day: string; value: number; when: string },
	as: NumberLook | undefined,
	words: NumberWords = {},
): QueryRow => ({
	id: day,
	kind: null,
	at: day,
	when,
	text: numberText(value, { as, ...words }),
	value,
	vals: { value },
	version: null,
});
