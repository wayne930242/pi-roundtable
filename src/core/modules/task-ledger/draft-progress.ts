import type { TransactionSQL } from "bun";
import type { Book } from "./access.ts";
import type { TaskRow } from "./reads.ts";

/** An older writer may have admitted a campaign without recording the task
 * revision. Neither its link nor a wall clock orders intervening notes. Under
 * the task lock we know it predates THIS note. Save that upper bound once. */
export async function witnessEarlierCampaign(
	tx: TransactionSQL,
	book: Book,
	task: TaskRow,
) {
	await tx`UPDATE ledger_turn_requests r SET progress_after=${task.version}
		WHERE r.progress_after IS NULL AND (r.conversation_id, r.request_id) = (
			SELECT c.conversation_id, c.request_id FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
			WHERE e.team_id=${book.team} AND e.owner_id=${book.owner} AND e.task_id=${task.id}
			AND e.assignment_version>=${task.work?.initial?.assignmentVersion ?? task.assignment_version}
			ORDER BY c.dispatch_order LIMIT 1
		)`;
}

/** One assignment's notes, not a grant. A missing witness gives a NULL
 * cutoff, so a prepared link alone never exposes draft progress. The first
 * manual handoff also proves its revision on older writers: the exact link
 * version was checked at dispatch. A later speech on a stopped link does not.
 * Pre-campaign manual confirmations retain their original scope. */
export function workerProgress(tx: TransactionSQL, book: Book, id: string) {
	const boundary = tx`SELECT t.assignment_version, CASE WHEN t.work IS NULL THEN t.assignment_version
		ELSE least((
			SELECT min(r.progress_after) FROM ledger_events e JOIN ledger_turn_requests r USING (conversation_id)
			WHERE e.team_id=t.team_id AND e.owner_id=t.owner_id AND e.task_id=t.id
			AND e.assignment_version>=coalesce((t.work->'initial'->>'assignmentVersion')::int, t.assignment_version)
		), (
			SELECT i.version FROM ledger_events i LEFT JOIN ledger_campaigns c USING (conversation_id)
			LEFT JOIN ledger_messages m ON m.id=c.message_id
			WHERE i.conversation_id=t.work->'initial'->>'conversationId'
			AND (NOT i.campaign_enabled OR m.role='handoff')
		)) END AS cutoff FROM ledger_tasks t WHERE t.team_id=${book.team} AND t.owner_id=${book.owner} AND t.id=${id}`;
	// Compute the first dispatch once, not once per progress entry.
	return tx`WITH first_run AS MATERIALIZED (${boundary})
		SELECT version, change->>'text' AS note FROM ledger_events JOIN first_run USING (assignment_version)
		WHERE team_id=${book.team} AND owner_id=${book.owner} AND task_id=${id}
		AND change->>'kind'='progress' AND version > first_run.cutoff`;
}
