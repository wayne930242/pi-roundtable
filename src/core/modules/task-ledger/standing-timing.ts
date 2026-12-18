import type { SQL, TransactionSQL } from "bun";
import type { Migration } from "../../db/migrations.ts";
import { nextStandingRun } from "../schedules/recurrence.ts";
import type { Actor } from "./access.ts";
import {
	TaskLedgerError,
	type TaskLedgerView,
	type TaskSummary,
} from "./ledger.ts";
import type { Confirmation } from "./standing-transfer.ts";

/** The slot belongs to the immutable confirmation, not the position among
 * currently active schedules. Two identical times still have distinct slots. */
export async function armTimings(
	tx: SQL | TransactionSQL,
	request: string,
	{
		version,
		assignmentVersion,
	}: Pick<TaskSummary, "version" | "assignmentVersion">,
	runs: Date[],
) {
	for (const [slot, at] of runs.entries()) {
		await tx`INSERT INTO ledger_standing_schedules (request_id,slot,assignment_version,brief_version,next_run)
			VALUES (${request},${slot},${assignmentVersion},${version},${at}) ON CONFLICT DO NOTHING`;
	}
}

export const standingDispatchMigration: Migration = {
	name: "standing-dispatch",
	async up(sql) {
		// Never overwrite a spent slot, even if an operator repeats the migration.
		await sql`CREATE TABLE IF NOT EXISTS ledger_standing_schedules (
			request_id text NOT NULL REFERENCES ledger_standing_decisions (request_id),
			slot integer NOT NULL CHECK (slot >= 0),
			assignment_version integer NOT NULL CHECK (assignment_version > 0),
			brief_version integer NOT NULL CHECK (brief_version >= assignment_version),
			next_run timestamptz,
			paused boolean NOT NULL DEFAULT false,
			removed boolean NOT NULL DEFAULT false,
			CHECK (NOT (paused OR removed) OR next_run IS NULL),
			PRIMARY KEY (request_id,slot)
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_standing_due ON ledger_standing_schedules (next_run) WHERE next_run IS NOT NULL`;
		// A link is not yet a campaign. Preserve provenance even if stopped before dispatch.
		await sql`CREATE TABLE IF NOT EXISTS ledger_standing_dispatches (
			conversation_id text PRIMARY KEY REFERENCES ledger_events (conversation_id),
			request_id text NOT NULL,
			slot integer NOT NULL,
			due_at timestamptz NOT NULL,
			FOREIGN KEY (request_id,slot) REFERENCES ledger_standing_schedules (request_id,slot),
			UNIQUE (request_id,slot,due_at)
		)`;
		// Only an explicit standing confirmation has authority. Its edit follows
		// the reviewed revision immediately, or follows its assignment change.
		// Never consult room schedules, messages, or the latest task description.
		const confirmed: {
			settings: Confirmation & { timeZone: string };
			decided_at: Date;
			version: number;
			assignmentVersion: number;
		}[] =
			await sql`SELECT d.settings,d.decided_at,e.version,e.assignment_version AS "assignmentVersion"
			FROM ledger_tasks t JOIN ledger_standing_decisions d ON d.request_id=t.standing_request_id
			JOIN ledger_events first ON first.team_id=t.team_id AND first.owner_id=t.owner_id AND first.task_id=t.id
			AND first.version=(d.settings->>'taskVersion')::int+1
			JOIN ledger_events e ON e.team_id=t.team_id AND e.owner_id=t.owner_id AND e.task_id=t.id
			AND e.version=first.version+CASE WHEN first.change->>'kind'='assign' THEN 1 ELSE 0 END
			WHERE d.status='confirmed' AND e.change->>'kind'='edit' AND e.change->>'description'=d.settings->>'document'
			AND NOT EXISTS (SELECT 1 FROM ledger_standing_schedules s WHERE s.request_id=d.request_id)`;
		for (const row of confirmed) {
			const { id, schedules, timeZone } = row.settings;
			const runs = schedules.map((recurrence) => {
				const at = nextStandingRun(recurrence, row.decided_at, timeZone);
				if (!at) throw new TaskLedgerError("invalid");
				return at;
			});
			await armTimings(sql, id, row, runs);
		}
	},
};

export async function readTimings(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
) {
	if (actor.agent !== null) throw new TaskLedgerError("denied");
	type Timing = Awaited<
		ReturnType<NonNullable<TaskLedgerView["standingSchedules"]>>
	>[number];
	// Number the entire task before filtering, as in campaign history. scheduledLink
	// and the first reservation commit together. A manual start on that same link
	// after a cancelled opening belongs to a different request, not this timing.
	const rows: (Timing & { number: number | null })[] = await tx`
		WITH campaigns AS (
			SELECT c.conversation_id, c.request_id, (row_number() OVER (ORDER BY c.dispatch_order))::int AS number
			FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
			WHERE e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${taskId}
		), admitted AS (
			SELECT f.request_id, f.slot, c.number FROM campaigns c
			JOIN ledger_standing_dispatches f USING (conversation_id)
			JOIN ledger_standing_outings o ON o.conversation_id=f.conversation_id AND o.request_id=f.request_id
			WHERE c.request_id=(SELECT r.request_id FROM ledger_turn_requests r
				WHERE r.conversation_id=c.conversation_id ORDER BY r.admission LIMIT 1)
		)
		SELECT s.slot,d.settings->'schedules'->s.slot AS recurrence,d.settings->>'timeZone' AS "timeZone",s.paused,
			CASE WHEN t.status='open' AND t.assignment_version=s.assignment_version THEN s.next_run END AS "nextRun", a.number
		FROM ledger_tasks t JOIN ledger_standing_schedules s ON s.request_id=t.standing_request_id
		JOIN ledger_standing_decisions d USING (request_id)
		LEFT JOIN admitted a ON a.request_id=s.request_id AND a.slot=s.slot AND d.settings->'schedules'->s.slot->>'kind'='once'
		WHERE t.team_id=${actor.team} AND t.owner_id=${actor.owner} AND t.id=${taskId} AND NOT s.removed ORDER BY s.slot`;
	return rows.map(({ number, ...timing }) =>
		number === null ? timing : { ...timing, campaignNumber: number },
	);
}

export async function disableTiming(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
	slot: number,
	action: "pause" | "remove",
) {
	if (
		!Number.isSafeInteger(slot) ||
		slot < 0 ||
		slot > 2147483647 ||
		(action !== "pause" && action !== "remove")
	)
		throw new TaskLedgerError("invalid");
	const [updated] =
		await tx`UPDATE ledger_standing_schedules s SET next_run=NULL,
		paused=${action === "pause"},removed=${action === "remove"} FROM ledger_tasks t
		WHERE t.team_id=${actor.team} AND t.owner_id=${actor.owner} AND t.id=${taskId}
		AND s.request_id=t.standing_request_id AND s.slot=${slot} AND NOT s.removed RETURNING 1`;
	if (!updated) throw new TaskLedgerError("not-found");
}
