import type { TransactionSQL } from "bun";
import { daysBefore } from "./clock.ts";
import {
	DAY_AGAIN_H,
	OPEN_DAYS,
	type Retry,
	type Skipped,
	WEEK_H,
} from "./source-days.ts";
import type { DayNumber, Lease } from "./sources.ts";

/** Only a successful call gets an entry in the coverage ledger. */
export async function keepDays(
	tx: TransactionSQL,
	lease: Lease,
	numbers: DayNumber[],
	zone: string,
) {
	const { id, team, owner, source, from, to, started } = lease;
	const at = new Date(started).toISOString();
	const hours = source.days ? WEEK_H : DAY_AGAIN_H;
	await tx`DELETE FROM web_space_source_asks
		WHERE team_id = ${team} AND owner_id = ${owner} AND source = ${source.id}
		AND at <= ${at}::text::timestamptz - make_interval(hours => ${hours})`;
	await tx`INSERT INTO web_space_source_asks
		(team_id, owner_id, source, lease, first_day, last_day, series, at)
		VALUES (${team}, ${owner}, ${source.id}, ${id}, ${from}::text::date, ${to}::text::date,
			${tx.array(Object.keys(source.series), "TEXT")}, ${at}::text::timestamptz)`;
	// A final answer can also say that a provisional number was not there after all.
	await tx`DELETE FROM web_space_series WHERE team_id = ${team} AND owner_id = ${owner}
		AND source = ${source.id} AND series = ANY(${tx.array(Object.keys(source.series), "TEXT")})
		AND day BETWEEN ${from}::text::date AND ${to}::text::date
		AND day <= ${daysBefore(lease.today, OPEN_DAYS)}::text::date
		AND (at AT TIME ZONE ${zone}::text)::date < day + ${OPEN_DAYS}::int`;
	if (!numbers.length) return;
	await tx`INSERT INTO web_space_series (team_id, owner_id, source, series, day, value, at)
		SELECT ${team}, ${owner}, ${source.id}, series, day, value, ${at}::text::timestamptz
		FROM jsonb_to_recordset(${JSON.stringify(numbers)}::text::jsonb)
			AS found (series text, day date, value double precision)
		ON CONFLICT (team_id, owner_id, source, series, day) DO UPDATE
		SET value = excluded.value, at = excluded.at`;
}

/** Never guess the reason for a refusal. Narrow it after a good newest read, and only
 * pass over a day refused on its own in two separate refreshes. */
function narrow({ from, to }: Lease, retry: Retry | null): Retry | null {
	if (from === to && retry?.alone && retry.from === from) return null;
	const count = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
	return {
		from,
		to,
		size: Math.max(1, Math.floor(count / 2)),
		alone: count === 1,
	};
}

interface State {
	refresh: boolean;
	retry: Retry | null;
	skipped: Skipped;
}

/** Finish only our lease. The caller holds the source lock when a queued press can take over. */
export async function finishRead(
	tx: TransactionSQL,
	lease: Lease,
	outcome: "success" | "stopped" | "refused",
) {
	const { id, source, team, owner, from, to, batch } = lease;
	const mine = tx`team_id = ${team} AND owner_id = ${owner} AND source = ${source.id} AND lease = ${id}`;
	const [row]: State[] =
		await tx`SELECT refresh, retry, skipped FROM web_space_sources WHERE ${mine} FOR UPDATE`;
	if (!row) return;
	const { skipped, refresh } = row;
	let { retry } = row;
	let passed = false;
	if (outcome === "success") {
		for (const day of Object.keys(skipped))
			if (day >= from && day <= to) delete skipped[day];
		if (retry && from <= retry.from && to >= retry.from) retry = null;
	} else if (outcome === "refused" && batch && lease.confirmed) {
		retry = narrow(lease, retry);
		if (!retry) {
			skipped[from] = lease.started;
			passed = true;
		}
	}
	const fresh = outcome === "success" && !batch;
	const failed = outcome === "refused" && !passed;
	await tx`UPDATE web_space_sources SET until = NULL, batch = false, refresh = false,
		retry = ${JSON.stringify(retry)}::text::jsonb, skipped = ${JSON.stringify(skipped)}::text::jsonb,
		answered_at = CASE WHEN ${fresh} THEN clock_timestamp() ELSE answered_at END,
		asked_at = CASE WHEN ${outcome === "stopped"} THEN coalesce(answered_at, to_timestamp(0))
			WHEN ${failed && batch} THEN clock_timestamp() ELSE asked_at END
		WHERE ${mine}`;
	return { refresh, continue: outcome === "success" || passed };
}
