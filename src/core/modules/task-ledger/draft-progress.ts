import type { TransactionSQL } from "bun";
import type { Book } from "./access.ts";

/** One assignment's progress, not a grant. The caller checks the live link or
 * holds the task lock for an owner opening. A missing first outing on a draft
 * gives a NULL boundary, so no notes qualify, even on a prepared link.
 * Plain tasks and assignments after a manual handoff keep their old scope.
 * Pre-campaign manual links have only the original confirmation to go by. */
export function workerProgress(tx: TransactionSQL, book: Book, id: string) {
	const boundary = tx`SELECT t.assignment_version, CASE
		WHEN t.work IS NULL THEN t.assignment_version
		WHEN EXISTS (SELECT 1 FROM ledger_events i
			WHERE i.conversation_id=t.work->'initial'->>'conversationId' AND NOT i.campaign_enabled)
			THEN (t.work->'initial'->>'version')::int
		ELSE (
			SELECT coalesce(c.admitted_version, greatest(e.version, (
				-- Writers predating the dispatch revision recorded database times on
				-- both rows. Never include a note on or before the link or a tied note.
				SELECT max(p.version) FROM ledger_events p
				WHERE p.team_id=e.team_id AND p.owner_id=e.owner_id AND p.task_id=e.task_id
				AND p.assignment_version=e.assignment_version AND p.at<=c.started_at
			))) FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
			WHERE e.team_id=t.team_id AND e.owner_id=t.owner_id AND e.task_id=t.id
			-- Before manual confirmation, an earlier assignment's schedule cannot
			-- start this assignment. A spent confirmation alone never starts work.
			AND e.assignment_version>=coalesce((t.work->'initial'->>'assignmentVersion')::int, t.assignment_version)
			ORDER BY c.dispatch_order LIMIT 1
		) END AS cutoff FROM ledger_tasks t WHERE t.team_id=${book.team} AND t.owner_id=${book.owner} AND t.id=${id}`;
	// Compute the first dispatch once, not once per progress entry.
	return tx`WITH first_run AS MATERIALIZED (${boundary})
		SELECT version, change->>'text' AS note FROM ledger_events JOIN first_run USING (assignment_version)
		WHERE team_id=${book.team} AND owner_id=${book.owner} AND task_id=${id}
		AND change->>'kind'='progress' AND version > first_run.cutoff`;
}
