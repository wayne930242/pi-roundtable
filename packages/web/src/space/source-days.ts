import type { SQL, TransactionSQL } from "bun";
import type { Logger } from "pi-roundtable";
import type { Scope } from "../pocket/store.ts";
import { spacesOf } from "./access.ts";
import { daysBefore } from "./clock.ts";
import { Definitions } from "./definitions.ts";
import { sourcesOf, sourcesOfQuery } from "./parts.ts";
import { SpaceError } from "./refusal.ts";
import type { Id, Query, SpaceSource } from "./types.ts";

/** Today's number and those of the two days before may still change. */
export const OPEN_DAYS = 3;
/** Ask for a day without a number again tomorrow, not on every visit. */
export const DAY_AGAIN_H = 24;
const MIN_HISTORY = 14;

/** Missing days before the three always refreshed, newest first. A successful empty read counts. */
export async function missingDays(
	sql: SQL | TransactionSQL,
	{ team, owner }: Scope,
	{ id, series }: SpaceSource,
	today: string,
	days: number,
): Promise<number[]> {
	if (days <= OPEN_DAYS) return [];
	const rows: { back: number }[] = await sql`SELECT back FROM (
		SELECT n AS back, ${today}::text::date - n AS day
		FROM generate_series(${OPEN_DAYS}::int, ${days - 1}::int) AS n
	) AS days WHERE EXISTS (
		SELECT 1 FROM unnest(${sql.array(Object.keys(series), "TEXT")}) AS wanted (series)
		WHERE NOT EXISTS (SELECT 1 FROM web_space_series AS known
			WHERE known.team_id = ${team} AND known.owner_id = ${owner} AND known.source = ${id}
			AND known.series = wanted.series AND known.day = days.day)
		AND NOT EXISTS (SELECT 1 FROM web_space_source_asks AS asked
			WHERE asked.team_id = ${team} AND asked.owner_id = ${owner} AND asked.source = ${id}
			AND wanted.series = ANY (asked.series)
			AND days.day BETWEEN asked.first_day AND asked.last_day
			AND asked.at > clock_timestamp() - make_interval(hours => ${DAY_AGAIN_H}))
	) ORDER BY back`;
	return rows.map(({ back }) => back);
}

/** Stop at a known day, even when more of the batch would fit. */
export function nextGap(today: string, missing: number[], limit: number) {
	const first = missing[0];
	if (first === undefined) return undefined;
	let length = 1;
	while (length < limit && missing[length] === first + length) length++;
	return {
		from: daysBefore(today, first + length - 1),
		to: daysBefore(today, first),
	};
}

/** A chart can ask for a longer range than the one it first shows. */
export interface ChosenRange {
	space: string;
	version: number;
	queries: [Id, Query][];
}

export function shownDays(queries: Query[], id: Id): number {
	return Math.max(
		0,
		...queries
			.filter((q) => sourcesOfQuery(q).includes(id))
			.map((q) => q.days ?? MIN_HISTORY),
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
