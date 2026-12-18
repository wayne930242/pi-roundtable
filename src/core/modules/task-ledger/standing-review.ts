import type { TransactionSQL } from "bun";

/** Owner reads and the locked first reservation use the same snapshot of t.
 * Slot zero survives removal. Its assignment catches A-B-A; intervening edits
 * catch a restored document without counting a rename or a progress note.
 * The fingerprint identifies the reviewed handoff, never an access grant. */
export function standingReview(tx: TransactionSQL) {
	return tx`CASE WHEN t.standing_request_id IS NOT NULL AND t.status='open'
		AND t.work IS NOT NULL AND t.work->'initial' IS NULL
		AND NOT EXISTS (
			SELECT 1 FROM ledger_standing_decisions d JOIN ledger_standing_schedules s USING(request_id)
			WHERE d.request_id=t.standing_request_id AND d.status='confirmed' AND s.slot=0
			AND s.assignment_version=t.assignment_version AND d.settings->>'assignee'=t.assignee
			AND d.settings->>'document'=t.description AND NOT EXISTS (
				SELECT 1 FROM ledger_events e WHERE e.team_id=t.team_id AND e.owner_id=t.owner_id
				AND e.task_id=t.id AND e.version>s.brief_version AND e.change->>'kind'='edit'
				AND e.change->>'description' IS DISTINCT FROM t.description
			)
		) THEN encode(sha256(convert_to(jsonb_build_array(t.id,t.standing_request_id,t.version,
			t.assignment_version,t.assignee,t.description)::text,'UTF8')),'hex') END AS standing_review`;
}
