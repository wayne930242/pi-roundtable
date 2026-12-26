import type { SQL, TransactionSQL } from "bun";
import {
	answerHead,
	answerOf,
	NOTHING,
	type NumberWords,
	numberField,
	rowOf,
	rowsAnswer,
	seriesRow,
} from "./answers.ts";
import { SERIES_FIELD } from "./catalog.ts";
import { whenOf } from "./clock.ts";
import { dailyAnswer } from "./daily.ts";
import { LIMITS } from "./limits.ts";
import { sourceOf } from "./rules/queries.ts";
import type {
	Cond,
	Id,
	Kind,
	Query,
	QueryAnswer,
	QueryRow,
	SourceInfo,
	SpaceDef,
	Vals,
} from "./types.ts";

/**
 * The answers of a definition's queries, worked out by PostgreSQL. A definition is data: every id
 * and value in it is a bound parameter, and nothing of it becomes text of a statement.
 */

type Sql = SQL | TransactionSQL;
type Part = SQL.Query<unknown>;

/** Whose records are read, and how times and numbers are told. */
export interface Reading {
	team: string;
	owner: string;
	space: string;
	now: Date;
	/** The host's IANA zone: a day is a day there. */
	zone: string;
	sources: Readonly<Record<Id, SourceInfo>>;
	words: NumberWords;
}

/**
 * One row for each record of a kind, or for each day of a series, in the same columns. `stamp` is
 * what the newest is the newest by.
 */
function rowsFrom(sql: Sql, at: Reading, from: string): Part {
	const { team, owner, space, zone } = at;
	const ref = sourceOf(from);
	if (ref)
		return sql`SELECT day::text AS id, day, day::timestamp AT TIME ZONE 'UTC' AS stamp, at AS made_at,
			jsonb_build_object(${SERIES_FIELD}::text, value) AS vals, NULL::int AS version, NULL::text AS by_id, NULL::text AS by_name
			FROM web_space_series WHERE team_id = ${team} AND owner_id = ${owner}
			AND source = ${ref.source} AND series = ${ref.series}`;
	return sql`SELECT id::text, (at AT TIME ZONE ${zone}::text)::date AS day, at AS stamp, made_at,
		vals, version, by_id, by_name
		FROM web_space_records WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${space}
		AND kind = ${from} AND gone_at IS NULL`;
}

/** A condition as `holds` in `answers.ts` reads it, over the column `vals`. */
function condition(sql: Sql, { f, op, v }: Cond): Part {
	const value = sql`(vals -> ${f}::text)`;
	const wanted = sql`${JSON.stringify(v)}::text::jsonb`;
	if (op === "eq" || op === "ne") {
		const known =
			typeof v === "boolean" ? sql`coalesce(${value}, 'false')` : value;
		// Of a value that was never written neither is true.
		return op === "eq"
			? sql`coalesce(${known} = ${wanted}, false)`
			: sql`coalesce(${known} <> ${wanted}, false)`;
	}
	if (typeof v !== "number") return sql`false`;
	const numbers = sql`coalesce(jsonb_typeof(${value}) = 'number', false)`;
	if (op === "gt") return sql`(${numbers} AND ${value} > ${wanted})`;
	if (op === "gte") return sql`(${numbers} AND ${value} >= ${wanted})`;
	if (op === "lt") return sql`(${numbers} AND ${value} < ${wanted})`;
	return sql`(${numbers} AND ${value} <= ${wanted})`;
}

const every = (sql: Sql, conds: readonly Cond[] = []): Part =>
	conds.reduce(
		(sum, cond) => sql`${sum} AND ${condition(sql, cond)}`,
		sql`true`,
	);
const some = (sql: Sql, conds: readonly Cond[]): Part =>
	conds.reduce(
		(sum, cond) => sql`${sum} OR ${condition(sql, cond)}`,
		sql`false`,
	);

/** The rows a query is about, as `FROM … WHERE …`. */
function matching(sql: Sql, at: Reading, query: Query): Part {
	const { all, any, days, onDays } = query;
	const today = sql`(${at.now.toISOString()}::text::timestamptz AT TIME ZONE ${at.zone}::text)::date`;
	return sql`FROM (${rowsFrom(sql, at, query.from)}) AS found WHERE (${every(sql, all)})
		${any ? sql`AND (${some(sql, any)})` : sql``}
		${days ? sql`AND day <= ${today}` : sql``}
		${days && !query.daily ? sql`AND day > ${today} - ${days}::int` : sql``}
		${
			onDays
				? sql`AND day IN (SELECT day FROM (${rowsFrom(sql, at, onDays.from)}) AS other WHERE ${every(sql, onDays.all)})`
				: sql``
		}`;
}

interface Found {
	id: string;
	day: string;
	stamp: Date;
	vals: Vals;
	version: number | null;
	by_id: string | null;
	by_name: string | null;
}

function aggregate(
	sql: Sql,
	of: string,
	measure: NonNullable<Query["daily"]>,
): Part {
	const number = sql`CASE WHEN jsonb_typeof(vals -> ${of}::text) = 'number'
		THEN (vals ->> ${of}::text)::numeric END`;
	return {
		count: sql`count(*)`,
		sum: sql`coalesce(sum(${number}), 0)`,
		avg: sql`avg(${number})`,
		min: sql`min(${number})`,
		max: sql`max(${number})`,
		last: sql`(array_agg(${number} ORDER BY stamp DESC, made_at DESC, id DESC))[1]`,
	}[measure];
}

export async function answerQuery(
	sql: Sql,
	at: Reading,
	def: SpaceDef,
	query: Query,
): Promise<QueryAnswer> {
	const kind = def.kinds.find((kind) => kind.id === query.from);
	const head = answerHead(def, query, at.sources);
	const field = kind && numberField(query, kind);
	const whole = matching(sql, at, query);
	const of = kind ? (field?.id ?? "") : SERIES_FIELD;
	if (query.daily) {
		// The newest N occupied days include every match inside N calendar days.
		// If any are empty, the extra history tells us whether to fill them with zero.
		const days = Math.min(query.days ?? 0, query.limit ?? LIMITS.rows);
		const worked = aggregate(sql, of, query.daily);
		const found: { day: string; value: number | null }[] = await sql`
			SELECT day::text AS day, (${worked})::float8 AS value ${whole}
			GROUP BY day ORDER BY day DESC LIMIT ${days}`;
		return dailyAnswer(
			head,
			query,
			field,
			at,
			new Map(found.map(({ day, value }) => [day, value])),
		);
	}
	if (query.pick === "rows" || query.pick === "last") {
		const limit = query.pick === "last" ? 1 : (query.limit ?? LIMITS.rows);
		const found: Found[] =
			await sql`SELECT id, day::text AS day, stamp, vals, version, by_id, by_name ${whole}
			ORDER BY stamp DESC, made_at DESC, id DESC LIMIT ${limit}`;
		const rows = found.map((one) => rowOfFound(one, at, kind, query, head.as));
		if (query.pick === "rows") return rowsAnswer(head, query, rows);
		const [last] = rows;
		return answerOf(head, query, field, {
			value: last?.value ?? null,
			at: last?.at ?? null,
			when: last?.when ?? "",
			text: last?.text ?? NOTHING,
		});
	}
	const worked = aggregate(sql, of, query.pick);
	const [row]: { value: number | null; day: string | null; stamp: Date }[] =
		await sql`SELECT (${worked})::float8 AS value, max(day)::text AS day, max(stamp) AS stamp ${whole}`;
	const newest = row?.day ? (kind ? row.stamp.toISOString() : row.day) : null;
	return answerOf(
		head,
		query,
		field,
		{
			value: row?.value ?? null,
			at: newest,
			when: newest === null ? "" : whenOf(newest, at.zone, at.now),
		},
		at.words,
	);
}

function rowOfFound(
	{ id, day, stamp, vals, version, by_id, by_name }: Found,
	{ owner, zone, now, words }: Reading,
	kind: Kind | undefined,
	query: Query,
	as: SourceInfo["series"][string]["as"],
): QueryRow {
	if (!kind)
		return seriesRow(
			{ day, value: Number(vals[SERIES_FIELD]), when: whenOf(day, zone, now) },
			as,
			words,
		);
	const at = stamp.toISOString();
	return rowOf(
		kind,
		query,
		{
			id,
			at,
			when: whenOf(at, zone, now),
			vals,
			version: version ?? 0,
			...(by_id !== owner && by_name !== null && { by: by_name }),
		},
		words,
	);
}
