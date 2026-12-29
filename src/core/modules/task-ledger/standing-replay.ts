import type { TransactionSQL } from "bun";
import type { StandingRecurrence } from "../schedules/recurrence.ts";
import type { Actor } from "./access.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import { unconfirmed } from "./task-check-records.ts";

type Proposal = Parameters<NonNullable<TaskLedgerView["proposeStanding"]>>[0];

/** What asks for a standing task: a campaign's worker, or the owner. */
export type StandingAsk =
	| {
			kind: "propose";
			taskId: string;
			conversationId: string;
			proposal: Proposal;
	  }
	| {
			kind: "initiate";
			taskId: string;
			conversationId: string | null;
			key: string;
			/** The task is made with it, in this transaction. */
			fresh?: { schedules: readonly StandingRecurrence[] };
	  };

/** Called after taking the same task lock as todo and closing writes. The
 * submitted unfinished list and the worker's own item visibility are irrelevant. */
export async function checkStandingClosing(
	tx: TransactionSQL,
	conversationId: string,
) {
	const [held] = await tx`SELECT 1 FROM ledger_standing_requests r
		JOIN ledger_tasks t ON t.id=r.task_id AND t.team_id=r.team_id AND t.owner_id=r.owner_id
		WHERE r.conversation_id=${conversationId} AND t.standing_request_id IS NULL
		AND NOT EXISTS (SELECT 1 FROM ledger_standing_decisions d WHERE d.request_id=r.id)
		AND EXISTS (SELECT 1 FROM ledger_todos i WHERE i.conversation_id=r.conversation_id AND i.result IS NULL)
		LIMIT 1`;
	if (held) throw new TaskLedgerError("transition");
}

/** Never replace a proposal, infer an origin, or revive an already spent request.
 * Only the submitting campaign's own identical payload is a worker replay. */
export async function previous(
	tx: TransactionSQL,
	actor: Actor,
	event: StandingAsk,
) {
	const { taskId, conversationId } = event;
	const replay =
		event.kind === "initiate"
			? tx`r.owner_key=${event.key}`
			: tx`r.owner_key IS NULL AND r.conversation_id=${conversationId} AND r.reason=${event.proposal.reason}
			AND r.suggested_schedule=${event.proposal.suggestedSchedule} AND r.future_work=${event.proposal.futureWork}`;
	const [match]: { id: string; conversationId: string | null }[] =
		await tx`SELECT r.id, r.conversation_id AS "conversationId"
		FROM ledger_standing_requests r WHERE r.team_id=${actor.team} AND r.owner_id=${actor.owner}
		AND r.task_id=${taskId} AND ${replay}`;
	if (match) {
		if (match.conversationId !== conversationId)
			throw new TaskLedgerError("conflict");
		return match.id;
	}
	const [standing] =
		await tx`SELECT 1 FROM ledger_tasks WHERE team_id=${actor.team}
		AND owner_id=${actor.owner} AND id=${taskId} AND standing_request_id IS NOT NULL`;
	if (standing) throw new TaskLedgerError("transition");
	// One question at a time: the task itself still waits for the owner.
	if (event.kind === "initiate" && (await unconfirmed(tx, actor, taskId)))
		throw new TaskLedgerError("transition");
	const [pending] = await tx`SELECT 1 FROM ledger_standing_requests r
		WHERE r.team_id=${actor.team} AND r.owner_id=${actor.owner} AND r.task_id=${taskId}
		AND r.conversation_id IS NOT DISTINCT FROM ${conversationId}
		AND NOT EXISTS (SELECT 1 FROM ledger_standing_decisions d WHERE d.request_id=r.id)`;
	if (pending) throw new TaskLedgerError("conflict");
	if (conversationId !== null) {
		const [open] =
			await tx`SELECT 1 FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
			WHERE e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${taskId}
			AND e.conversation_id=${conversationId}
			AND NOT EXISTS (SELECT 1 FROM ledger_campaign_closings WHERE conversation_id=${conversationId})`;
		if (!open) throw new TaskLedgerError("transition");
	}
}
