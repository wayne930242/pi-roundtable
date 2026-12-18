import type { TransactionSQL } from "bun";
import type { TaskRow } from "./reads.ts";

/** Slot zero pins the standing assignment and document even after removal.
 * Match the locked task, or the same row (t) in a read projection. */
export function standingAssignment(tx: TransactionSQL, task?: TaskRow) {
	return tx`FROM ledger_standing_decisions d JOIN ledger_standing_schedules s USING(request_id)
		WHERE d.request_id=${task ? tx`${task.standing_request_id}` : tx`t.standing_request_id`}
		AND d.status='confirmed' AND s.slot=0
		AND s.assignment_version=${task ? tx`${task.assignment_version}` : tx`t.assignment_version`}
		AND d.settings->>'assignee'=${task ? tx`${task.assignee}` : tx`t.assignee`}`;
}

export async function standingBrief(tx: TransactionSQL, task: TaskRow) {
	const [brief]: { document: string; briefVersion: number }[] =
		await tx`SELECT d.settings->>'document' AS document, s.brief_version AS "briefVersion"
		${standingAssignment(tx, task)}`;
	return brief;
}

/** Owner reads and the locked first reservation use the same snapshot of t.
 * Slot zero survives removal. Its assignment catches A-B-A; intervening edits
 * catch a restored document without counting a rename or a progress note.
 * The fingerprint identifies the reviewed handoff, never an access grant. */
export function standingReview(tx: TransactionSQL) {
	return tx`CASE WHEN t.standing_request_id IS NOT NULL AND t.status='open'
		AND t.work IS NOT NULL AND t.work->'initial' IS NULL
		AND NOT EXISTS (
			SELECT 1 ${standingAssignment(tx)}
			AND d.settings->>'document'=t.description AND NOT EXISTS (
				SELECT 1 FROM ledger_events e WHERE e.team_id=t.team_id AND e.owner_id=t.owner_id
				AND e.task_id=t.id AND e.version>s.brief_version AND e.change->>'kind'='edit'
				AND e.change->>'description' IS DISTINCT FROM t.description
			)
		) THEN encode(sha256(convert_to(jsonb_build_array(t.id,t.standing_request_id,t.version,
			t.assignment_version,t.assignee,t.description)::text,'UTF8')),'hex') END AS standing_review`;
}
