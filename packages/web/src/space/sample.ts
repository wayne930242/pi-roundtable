import {
	answerHead,
	answerOf,
	digitsOf,
	holds,
	type NumberWords,
	numberField,
	rowOf,
	rowsAnswer,
	seriesRow,
} from "./answers.ts";
import { daysBefore, whenOf } from "./clock.ts";
import { dailyAnswer } from "./daily.ts";
import { shownOf } from "./filter.ts";
import { LIMITS } from "./limits.ts";
import { sourceOf } from "./rules/queries.ts";
import type {
	Field,
	Id,
	Kind,
	Query,
	QueryAnswer,
	QueryRow,
	SourceInfo,
	SpaceDef,
	SpaceState,
	Vals,
} from "./types.ts";

/**
 * Invented records for checks and drawings: always the same for the same definition, and made
 * from the types of its fields alone.
 */

export interface SampleRecord {
	id: string;
	kind: Id;
	at: string;
	vals: Vals;
	/** 1 unless it was changed. */
	version?: number;
}
interface SampleOptions {
	/** How many records; at least the five that `sampleOf` always has. */
	count?: number;
	/** The time of the newest one. A fixed day unless given. */
	until?: Date;
}
const DAY = 86_400_000;
const FIXED = new Date("2026-01-31T07:20:00.000Z");

/** A long run of Chinese without a place to break, then a sentence; escaped, since code holds no Chinese. */
const LONG = `${"\u9019\u662f\u4e00\u6bb5\u5f88\u9577\u7684\u6587\u5b57\u4e2d\u9593".repeat(4)}\u6c92\u6709\u65b7\uff0c\u5f8c\u9762\u624d\u505c\u4e0b\u4f86\u3002`;
const SHORT = [
	"\u65e9\u4e0a\u8d77\u5e8a\u5f8c",
	"\u6563\u6b65\u56de\u4f86",
	"\u6668\u9593",
];

/** The minimal standard generator: small, and the same everywhere. */
function randoms(name: string): () => number {
	let seed = 1224;
	for (const letter of name)
		seed = (seed * 31 + (letter.codePointAt(0) ?? 0)) % 2147483646;
	seed += 1;
	return () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
}

/** The limits of a number field and the values between them that its step allows. */
function numbers(field: Field) {
	const min = field.min ?? Math.min(0, (field.max ?? 100) - 100);
	const max = field.max ?? min + (field.as === "minutes" ? 720 : 100);
	const step = field.step ?? 1;
	const digits = Math.max(digitsOf({ ...field, step }), digitsIn(min));
	const steps = Math.floor((max - min) / step + 1e-9);
	const at = (share: number) =>
		Number((min + Math.round(steps * share) * step).toFixed(digits));
	return { at, max: steps > 0 ? at(1) : min };
}
const digitsIn = (value: number) =>
	/\.(\d+)$/.exec(`${value}`)?.[1]?.length ?? 0;

type Case = "usual" | "least" | "most" | "long" | "bare";
/** The newest record is a usual one; each odd case stands among the next. */
const CASES: Case[] = ["usual", "least", "most", "long", "bare"];

function sampleValue(
	field: Field,
	kind: Case,
	random: () => number,
	index: number,
): Vals[string] {
	switch (field.type) {
		case "number": {
			const { at, max } = numbers(field);
			if (kind === "least") return at(0);
			return kind === "most" ? max : at(0.42 + random() * 0.16);
		}
		case "text":
			return kind === "long" ? LONG : (SHORT[index % SHORT.length] ?? LONG);
		case "choice": {
			const choices = field.choices ?? [];
			if (kind === "most") return choices.at(-1) ?? "";
			return (
				choices[kind === "least" ? 0 : Math.floor(random() * choices.length)] ??
				""
			);
		}
		case "check":
			return kind === "most" || (kind === "usual" && random() > 0.5);
	}
}

/**
 * Records of one kind, newest first, a day apart: usual values, both limits, a long Chinese text,
 * and one whose optional fields are all empty.
 */
export function sampleOf(
	kind: Kind,
	{ count = 14, until = FIXED }: SampleOptions = {},
): SampleRecord[] {
	const random = randoms(kind.id);
	return Array.from(
		{ length: Math.max(count, CASES.length) },
		(_, index): SampleRecord => {
			const which = CASES[index] ?? "usual";
			const vals: Vals = {};
			for (const field of kind.fields) {
				if (field.retired || (which === "bare" && field.optional)) continue;
				vals[field.id] = sampleValue(field, which, random, index);
			}
			return {
				id: uuid(kind.id, index),
				kind: kind.id,
				at: new Date(until.getTime() - index * DAY).toISOString(),
				vals,
			};
		},
	);
}
function uuid(name: string, index: number): string {
	const random = randoms(`${name} ${index}`);
	const hex = (length: number) =>
		Array.from({ length }, () => Math.floor(random() * 16).toString(16)).join(
			"",
		);
	return `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
}

/** One number a day of a source, newest first. */
export function sampleSeries(
	from: string,
	{ count = 14, until = FIXED, as }: SampleOptions & Pick<Field, "as"> = {},
): { day: string; value: number }[] {
	const random = randoms(from);
	const [low, high] = as === "minutes" ? [330, 480] : [40, 60];
	return Array.from({ length: count }, (_, index) => ({
		day: new Date(until.getTime() - index * DAY).toISOString().slice(0, 10),
		value: Math.round(low + random() * (high - low)),
	}));
}

interface AnswerOptions extends SampleOptions, NumberWords {
	sources?: Readonly<Record<Id, SourceInfo>>;
	/** No record at all. */
	empty?: boolean;
	/** The records of a kind in place of the invented ones, newest first. */
	records?: (kind: Kind) => readonly SampleRecord[];
}

/** What the state could hold at `/data` for this definition, worked out as a real answer is. */
export function sampleAnswers(
	def: SpaceDef,
	options: AnswerOptions = {},
): SpaceState["data"] {
	return Object.fromEntries(
		Object.entries(def.queries).map(([id, query]) => [
			id,
			sampleAnswer(def, query, options),
		]),
	);
}

const dayOf = (row: QueryRow) => row.at.slice(0, 10);

function sampleAnswer(
	def: SpaceDef,
	query: Query,
	options: AnswerOptions,
): QueryAnswer {
	const head = answerHead(def, query, options.sources);
	const kind = def.kinds.find((kind) => kind.id === query.from);
	const { all = [], any, onDays, days } = query;
	const other =
		onDays &&
		new Set(
			sampleRows(def, onDays.from, options)
				.filter(({ vals }) => onDays.all.every((cond) => holds(cond, vals)))
				.map(dayOf),
		);
	const today = (options.until ?? FIXED).toISOString().slice(0, 10);
	const first = days && daysBefore(today, days - 1);
	const newest = sampleRows(def, query.from, options, query).filter(
		(row) =>
			(query.daily ? dayOf(row) <= today : !first || dayOf(row) >= first) &&
			(!other || other.has(dayOf(row))) &&
			all.every((cond) => holds(cond, row.vals)) &&
			(!any || any.some((cond) => holds(cond, row.vals))),
	);
	if (query.daily) {
		const groups = Map.groupBy(newest, dayOf);
		const measure = { ...query, pick: query.daily };
		return dailyAnswer(
			head,
			query,
			kind && numberField(query, kind),
			{ now: options.until ?? FIXED, zone: "UTC", words: options },
			new Map([...groups].map(([day, rows]) => [day, pickOf(measure, rows)])),
		);
	}
	if (query.pick === "rows")
		return rowsAnswer(head, query, newest.slice(0, query.limit ?? LIMITS.rows));
	const [last] = newest;
	return answerOf(
		head,
		query,
		kind && numberField(query, kind),
		{
			value: pickOf(query, newest),
			at: last?.at ?? null,
			when: last?.when ?? "",
			...(last && { text: last.text }),
		},
		options,
	);
}

/** The sample of a kind or a series, newest first; `query` says which number of a kind is read. */
function sampleRows(
	def: SpaceDef,
	from: Query["from"],
	options: AnswerOptions,
	query: Query = { from, pick: "rows" },
): QueryRow[] {
	if (options.empty) return [];
	const now = options.until ?? FIXED;
	const kind = def.kinds.find((kind) => kind.id === from);
	if (kind) {
		const records = options.records?.(kind) ?? sampleOf(kind, options);
		return records.map((record) =>
			rowOf(
				kind,
				query,
				{ version: 1, ...record, when: whenOf(record.at, "UTC", now) },
				options,
			),
		);
	}
	const ref = sourceOf(from);
	const as = ref && options.sources?.[ref.source]?.series[ref.series]?.as;
	return sampleSeries(from, { ...options, as }).map(({ day, value }) =>
		seriesRow({ day, value, when: whenOf(day, "UTC", now) }, as, options),
	);
}

function pickOf(query: Query, rows: QueryRow[]): number | null {
	const values = rows.flatMap((row) => row.value ?? []);
	const sum = values.reduce((sum, value) => sum + value, 0);
	switch (query.pick) {
		case "rows":
			return null;
		case "last":
			return rows[0]?.value ?? null;
		case "count":
			return rows.length;
		case "sum":
			return sum;
		case "avg":
			return values.length ? sum / values.length : null;
		case "min":
			return values.length ? Math.min(...values) : null;
		case "max":
			return values.length ? Math.max(...values) : null;
	}
}

/** A whole state to draw a page from, for the owner, with nothing chosen yet. */
export const sampleState = (
	def: SpaceDef,
	options: AnswerOptions = {},
): SpaceState => {
	const data = sampleAnswers(def, options);
	return {
		data,
		me: { owner: true },
		ui: {},
		shown: shownOf(def, { data, ui: {} }),
	};
};
