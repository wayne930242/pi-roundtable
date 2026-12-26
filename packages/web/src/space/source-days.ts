import type { SQL, TransactionSQL } from "bun";
import type { Logger } from "pi-roundtable";
import type { Scope } from "../pocket/store.ts";
import { spacesOf } from "./access.ts";
import type { SourceCopy } from "./api-types.ts";
import { daysBefore } from "./clock.ts";
import { Definitions } from "./definitions.ts";
import { LIMITS } from "./limits.ts";
import { sourcesOf, sourcesOfQuery } from "./parts.ts";
import { SpaceError } from "./refusal.ts";
import type { Id, Query, SpaceSource } from "./types.ts";

/** Today's number and those of the two days before may still change. */
export const OPEN_DAYS = 3;
/** Empty days in a long history need not all be fetched again every morning. */
export const DAY_AGAIN_H = 24;
export const WEEK_H = 7 * DAY_AGAIN_H;
export interface Retry {
	from: string;
	to: string;
	size: number;
	alone: boolean;
}
export type Skipped = Record<string, number>;

export function waiting(skipped: Skipped, day: string, now: number): boolean {
	const at = skipped[day];
	return at !== undefined && now - at < WEEK_H * 3_600_000;
}
const MIN_HISTORY = 14;

/** Missing days before the three always refreshed, newest first. A successful empty read counts. */
export async function missingDays(
	sql: SQL | TransactionSQL,
	{ team, owner }: Scope,
	{ id, series, days: batch }: SpaceSource,
	today: string,
	days: number,
	zone: string,
	now: number,
): Promise<number[]> {
	if (days <= OPEN_DAYS) return [];
	const rows: { back: number }[] = await sql`SELECT back FROM (
		SELECT n AS back, ${today}::text::date - n AS day
		FROM generate_series(${OPEN_DAYS}::int, ${days - 1}::int) AS n
	) AS days WHERE EXISTS (
		SELECT 1 FROM unnest(${sql.array(Object.keys(series), "TEXT")}) AS wanted (series)
		WHERE NOT EXISTS (SELECT 1 FROM web_space_series AS known
			WHERE known.team_id = ${team} AND known.owner_id = ${owner} AND known.source = ${id}
			AND known.series = wanted.series AND known.day = days.day
			AND (known.at AT TIME ZONE ${zone}::text)::date >= days.day + ${OPEN_DAYS}::int)
		AND NOT EXISTS (SELECT 1 FROM web_space_source_asks AS asked
			WHERE asked.team_id = ${team} AND asked.owner_id = ${owner} AND asked.source = ${id}
			AND wanted.series = ANY (asked.series)
			AND days.day BETWEEN asked.first_day AND asked.last_day
			AND (asked.at AT TIME ZONE ${zone}::text)::date >= days.day + ${OPEN_DAYS}::int
			AND asked.at > ${new Date(now).toISOString()}::text::timestamptz - make_interval(hours =>
				CASE WHEN ${batch !== undefined} AND days.back > 7 THEN ${WEEK_H}::int ELSE ${DAY_AGAIN_H}::int END))
	) ORDER BY back`;
	return rows.map(({ back }) => back);
}

/** The page reports only gaps inside its own range. Unbatched sources have no background
 * work, but a provisional reading still needs a final one at the next refresh. */
export async function coverage(
	sql: SQL | TransactionSQL,
	whose: Scope,
	source: SpaceSource,
	days: number,
	{
		today,
		now,
		zone,
		skipped,
	}: { today: string; now: number; zone: string; skipped: Skipped },
): Promise<Pick<SourceCopy, "filling" | "incomplete">> {
	if (days <= OPEN_DAYS) return {};
	const oldest = daysBefore(today, days - 1);
	if (!source.days) {
		const partial =
			await sql`SELECT 1 FROM web_space_series WHERE team_id = ${whose.team} AND owner_id = ${whose.owner}
			AND source = ${source.id} AND series = ANY(${sql.array(Object.keys(source.series), "TEXT")})
			AND day BETWEEN ${oldest}::text::date AND ${daysBefore(today, OPEN_DAYS)}::text::date
			AND (at AT TIME ZONE ${zone}::text)::date < day + ${OPEN_DAYS}::int LIMIT 1`;
		return partial.length ? { filling: true } : {};
	}
	const missing = await missingDays(sql, whose, source, today, days, zone, now);
	const filling = missing.some(
		(back) => !waiting(skipped, daysBefore(today, back), now),
	);
	const incomplete = Object.keys(skipped).some(
		(day) => day >= oldest && day <= today,
	);
	return {
		...(filling && { filling: true }),
		...(incomplete && { incomplete: true }),
	};
}

/** Stop at a known day, even when more of the batch would fit. */
export function nextGap(
	today: string,
	missing: number[],
	limit: number,
	retry: Retry | null,
) {
	const first = missing[0];
	if (first === undefined) return undefined;
	const to = daysBefore(today, first);
	if (retry && to >= retry.from) {
		if (to <= retry.to)
			limit = Math.min(
				limit,
				retry.size,
				1 + (Date.parse(to) - Date.parse(retry.from)) / 86_400_000,
			);
		else
			limit = Math.min(
				limit,
				(Date.parse(to) - Date.parse(retry.to)) / 86_400_000,
			);
	}
	let length = 1;
	while (length < limit && missing[length] === first + length) length++;
	return {
		from: daysBefore(today, first + length - 1),
		to,
	};
}

/** A chart can ask for a longer range than the one it first shows. */
export interface ChosenRange {
	space: string;
	version: number;
	queries: [Id, Query][];
}

function lookback({ days, pick, limit, all, any, onDays }: Query): number {
	if (days !== undefined) return Math.min(days, LIMITS.days);
	if (all?.length || any?.length || onDays) return LIMITS.days;
	if (pick === "last") return MIN_HISTORY;
	// The limit takes the newest rows before the page orders them.
	if (pick === "rows" && limit !== undefined)
		return Math.min(LIMITS.days, Math.max(MIN_HISTORY, limit));
	return LIMITS.days;
}

export function shownDays(queries: Query[], id: Id): number {
	return Math.max(
		0,
		...queries.filter((q) => sourcesOfQuery(q).includes(id)).map(lookback),
	);
}

/** Recheck what is live on each wake: a Space may have been changed or archived during the pause. */
export async function neededDays(
	sql: SQL,
	{ team, owner }: Scope,
	id: Id,
	chosen: Map<string, number>,
	logger: Pick<Logger, "warn">,
): Promise<number> {
	const definitions = new Definitions(() => team, logger);
	let days = 0;
	for (const space of await spacesOf(team, owner).all(sql, false)) {
		const live = await definitions.live(sql, space).catch((error: unknown) => {
			if (!(error instanceof SpaceError)) throw error;
		});
		if (!live || !sourcesOf(live.def).has(id)) continue;
		days = Math.max(
			days,
			MIN_HISTORY,
			shownDays(Object.values(live.def.queries), id),
			chosen.get(JSON.stringify([space.id, live.version])) ?? 0,
		);
	}
	return days;
}
