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

/** Older manual openings checked the exact link version at dispatch, including
 * repeats. Scheduled handoffs checked only the assignment. A later request on
 * a stopped link cannot retroactively admit the original handoff. */
function manualHandoff(tx: TransactionSQL) {
	return tx`SELECT min(e.version) FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
		JOIN ledger_messages m ON m.id=c.message_id AND m.conversation_id=e.conversation_id
		WHERE e.team_id=t.team_id AND e.owner_id=t.owner_id AND e.task_id=t.id
		AND (e.conversation_id=t.work->'initial'->>'conversationId' OR e.campaign_document IS NOT NULL)
		AND NOT EXISTS (SELECT 1 FROM ledger_standing_dispatches d WHERE d.conversation_id=e.conversation_id)
		AND m.role='handoff' AND c.request_id=(SELECT r.request_id FROM ledger_turn_requests r
			WHERE r.conversation_id=e.conversation_id ORDER BY r.admission LIMIT 1)`;
}

/** Before campaigns the handoff itself could survive a veto or Stop. Only a
 * response to that same turn proves delivery, not an answer to later speech. */
function legacyHandoff(tx: TransactionSQL) {
	return tx`SELECT i.version FROM ledger_events i
		WHERE i.conversation_id=t.work->'initial'->>'conversationId' AND NOT i.campaign_enabled
		AND EXISTS (SELECT 1 FROM ledger_messages m JOIN ledger_messages reply USING (conversation_id, turn_id)
			WHERE m.conversation_id=i.conversation_id AND m.role='handoff' AND reply.role='assistant')`;
}

/** One assignment's notes, not a grant. Without a dispatch witness or a
 * proven manual handoff, the NULL cutoff excludes all draft progress. */
export function workerProgress(tx: TransactionSQL, book: Book, id: string) {
	const boundary = tx`SELECT t.assignment_version, CASE WHEN t.work IS NULL THEN t.assignment_version
		ELSE least((
			SELECT min(r.progress_after) FROM ledger_events e JOIN ledger_turn_requests r USING (conversation_id)
			WHERE e.team_id=t.team_id AND e.owner_id=t.owner_id AND e.task_id=t.id
			AND e.assignment_version>=coalesce((t.work->'initial'->>'assignmentVersion')::int, t.assignment_version)
		), (${manualHandoff(tx)}), (${legacyHandoff(tx)})) END AS cutoff
		FROM ledger_tasks t WHERE t.team_id=${book.team} AND t.owner_id=${book.owner} AND t.id=${id}`;
	// Compute the first dispatch once, not once per progress entry.
	return tx`WITH first_run AS MATERIALIZED (${boundary})
		SELECT version, change->>'text' AS note FROM ledger_events JOIN first_run USING (assignment_version)
		WHERE team_id=${book.team} AND owner_id=${book.owner} AND task_id=${id}
		AND change->>'kind'='progress' AND version > first_run.cutoff`;
}
