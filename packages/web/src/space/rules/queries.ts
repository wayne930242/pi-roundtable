import { LIMITS } from "../limits.ts";
import type {
	CheckOptions,
	Id,
	Kind,
	Query,
	QueryPick,
	SourceRef,
} from "../types.ts";
import {
	liveField,
	numbersOf,
	readConds,
	SERIES,
	type Target,
	targetOf,
} from "./kinds.ts";
import { own, type Raw, type Reader, step } from "./reader.ts";

/** A query that could be read, with what it reads. */
export interface Known {
	query: Query;
	target: Target;
}
/** Every query id that was written; undefined for one with a fault, so that naming it is no second fault. */
export type KnownQueries = ReadonlyMap<Id, Known | undefined>;

const MEASURES = ["last", "count", "sum", "avg", "min", "max"] as const;
const PICKS: readonly QueryPick[] = ["rows", ...MEASURES];
const SOURCE = /^source:([a-z][a-z0-9_]{0,31})\.([a-z][a-z0-9_]{0,31})$/;

export const isSource = (from: string): from is SourceRef =>
	from.startsWith("source:");
/** `source:watch.sleep` as its two ids. */
export function sourceOf(from: string): { source: Id; series: Id } | undefined {
	const [, source, series] = SOURCE.exec(from) ?? [];
	return source && series ? { source, series } : undefined;
}

/** Whether the host has this source; without a list of them, only its form is known. */
export function knownSource(
	r: Reader,
	options: CheckOptions,
	source: Id,
	path: string,
) {
	const { sources } = options;
	if (!sources) return {};
	const info = own(sources, source);
	if (info) return { info };
	return r.add(
		"unknown_source",
		path,
		`the host has: ${Object.keys(sources).join(", ") || "no source"}`,
	);
}

function readFrom(
	r: Reader,
	value: unknown,
	path: string,
	kinds: ReadonlyMap<Id, Kind>,
	options: CheckOptions,
): { from: string; target: Target } | undefined {
	if (typeof value === "string" && isSource(value)) {
		const ref = sourceOf(value);
		if (!ref)
			return r.add("unknown_source", path, "write source:<source>.<series>");
		const found = knownSource(r, options, ref.source, path);
		if (!found) return;
		if (found.info && !own(found.info.series, ref.series))
			return r.add(
				"unknown_source",
				path,
				`${ref.source} has: ${Object.keys(found.info.series).join(", ")}`,
			);
		return { from: value, target: SERIES };
	}
	const kind = liveKind(r, value, path, kinds);
	return kind && { from: kind.id, target: targetOf(kind, r) };
}

export function liveKind(
	r: Reader,
	id: unknown,
	path: string,
	kinds: ReadonlyMap<Id, Kind>,
): Kind | undefined {
	const kind = typeof id === "string" ? kinds.get(id) : undefined;
	if (!kind && r.lostKind) return;
	if (!kind)
		return r.add(
			"unknown_kind",
			path,
			`must be one of: ${[...kinds.keys()].join(", ") || "no kind yet"}`,
		);
	if (kind.retired)
		return r.add("retired", path, `kind \`${kind.id}\` is retired`);
	return kind;
}

function readQuery(
	r: Reader,
	value: unknown,
	path: string,
	kinds: ReadonlyMap<Id, Kind>,
	options: CheckOptions,
): Known | undefined {
	const raw = r.object(value, path);
	if (!raw) return;
	const before = r.faults.length;
	r.only(raw, path, [
		"name",
		"from",
		"all",
		"any",
		"onDays",
		"days",
		"pick",
		"daily",
		"of",
		"order",
		"limit",
	]);
	const name = r.may(raw, path, "name", (v, path) =>
		r.text(v, path, LIMITS.name),
	);
	const base = r.need(raw, path, "from", (v, path) =>
		readFrom(r, v, path, kinds, options),
	);
	const pick = r.need(raw, path, "pick", (v, path) => r.pick(v, path, PICKS));
	const days = r.may(raw, path, "days", (v, path) =>
		r.number(v, path, { min: 1, max: LIMITS.days, whole: true }),
	);
	const conds = (key: string, target: Target, holder: Raw, path: string) =>
		r.may(holder, path, key, (v, path) => readConds(r, v, path, target));
	const onDays = r.may(raw, path, "onDays", (v, path) => {
		const raw = r.object(v, path);
		if (!raw) return;
		r.only(raw, path, ["from", "all"]);
		const other = r.need(raw, path, "from", (v, path) =>
			readFrom(r, v, path, kinds, options),
		);
		if (!Object.hasOwn(raw, "all")) r.need(raw, path, "all", () => undefined);
		const all = other && conds("all", other.target, raw, path);
		return other && all
			? { from: other.from as Id | SourceRef, all }
			: undefined;
	});
	const order = r.may(raw, path, "order", (v, path) =>
		r.pick(v, path, ["new", "old"] as const),
	);
	const limit = r.may(raw, path, "limit", (v, path) =>
		r.number(v, path, { min: 1, max: LIMITS.rows, whole: true }),
	);
	if (pick && pick !== "rows")
		for (const key of ["order", "limit"])
			if (Object.hasOwn(raw, key))
				r.add(
					"rows_only",
					step(path, key),
					`\`${key}\` is for \`pick: "rows"\``,
				);
	if (!base || !pick) return;
	const { target } = base;
	const daily = r.may(raw, path, "daily", (v, at) => {
		if (!target.kind)
			return r.add(
				"wrong_query",
				at,
				"a source already has one number per day; omit `daily`",
			);
		if (pick !== "rows")
			return r.add("rows_only", at, '`daily` needs `pick: "rows"`');
		if (!days)
			return r.add("missing", step(path, "days"), "`daily` needs `days`");
		return r.pick(v, at, MEASURES);
	});
	const measure = daily ?? pick;
	const all = conds("all", target, raw, path);
	const any = conds("any", target, raw, path);
	const of = r.may(raw, path, "of", (v, path) => {
		if (measure === "count")
			return r.add("needs_number", path, "`count` counts records, not a field");
		const field = liveField(r, target, v, path);
		if (!field) return;
		if (field.type === "number") return field.id;
		return r.add("needs_number", path, `\`${field.id}\` is no number field`);
	});
	if (
		(["sum", "avg", "min", "max"].includes(measure) || daily === "last") &&
		!Object.hasOwn(raw, "of")
	)
		r.add(
			"needs_number",
			step(path, "of"),
			`\`${measure}\` needs \`of\`: ${
				numbersOf(target)
					.map((field) => field.id)
					.join(", ") || "but this kind has no number"
			}`,
		);
	if (r.faults.length > before) return;
	return {
		target: daily ? SERIES : target,
		query: {
			...(name !== undefined && { name }),
			from: base.from as Id | SourceRef,
			...(all && { all }),
			...(any && { any }),
			...(onDays && { onDays }),
			...(days !== undefined && { days }),
			pick,
			...(daily && { daily }),
			...(of && { of }),
			...(order && { order }),
			...(limit !== undefined && { limit }),
		},
	};
}

export function readQueries(
	r: Reader,
	raw: Raw,
	kinds: ReadonlyMap<Id, Kind>,
	options: CheckOptions,
): KnownQueries {
	const known = new Map<Id, Known | undefined>();
	r.need(raw, "", "queries", (value, path) => {
		const queries = r.object(value, path);
		if (!queries) return;
		const entries = Object.entries(queries);
		if (entries.length > LIMITS.queries)
			r.add("too_many", path, `at most ${LIMITS.queries} queries`);
		for (const [key, value] of entries) {
			const at = step(path, key);
			const id = r.id(key, at);
			const query = readQuery(r, value, at, kinds, options);
			known.set(key, id ? query : undefined);
		}
		return true;
	});
	return known;
}
