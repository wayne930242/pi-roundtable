import type { TransactionSQL } from "bun";
import { campaignTools } from "../../domain/campaign-tools.ts";
import type { SessionTool } from "../../domain/sessions.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { Actor } from "./access.ts";
import { TaskLedgerError } from "./ledger.ts";
import { currentSession } from "./reads.ts";
import { campaignTurn } from "./turn-requests.ts";

/** Only the original turn may attest that this installation expires on return. */
export function bindCampaignTool(
	ledger: object,
	owner: SessionTool,
	name: string,
) {
	campaignTools.tools.set(owner, {
		ledger,
		name,
		snapshot: owner.snapshot,
		active(call) {
			const grant = campaignTurn.getStore();
			return (
				grant?.ledger === ledger &&
				!grant.signal.aborted &&
				grant.turnId === call.turnId &&
				grant.conversationId === call.agent?.task?.conversationId
			);
		},
	});
}

/** Bind on view creation, not first use. Neither a retained view nor a sibling
 * session can borrow the lease of a later dispatch. */
export function campaignAccess(ledger: object, signal?: AbortSignal) {
	const grant = campaignTurn.getStore();
	const cancelled = () => grant?.signal.aborted || signal?.aborted;
	return {
		identity: grant?.identity,
		async run<T>(
			tx: TransactionSQL,
			actor: Actor,
			lock: "read" | "write",
			operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
		) {
			if (
				actor.manager ||
				!grant ||
				grant.ledger !== ledger ||
				grant !== campaignTurn.getStore() ||
				grant.conversationId !== actor.conversationId ||
				cancelled()
			)
				throw new TaskLedgerError("denied");
			const id = actor.conversationId;
			const row = await currentSession(tx, actor, id, lock);
			if (!row?.campaign_enabled) throw new TaskLedgerError("denied");
			// Stop, takeover and reassignment serialize on this same task lock. Read the
			// lease in a new statement after waiting, not in the lock statement's snapshot.
			const [live] =
				await tx`SELECT 1 FROM ledger_campaigns JOIN ledger_status_cards USING (conversation_id)
				WHERE conversation_id = ${id} AND lease = ${grant.lease}`;
			if (
				!live ||
				!(await lockOwner(tx, actor.owner, grant.identity)) ||
				cancelled()
			)
				throw new TaskLedgerError("denied");
			const result = await operation(tx, actor);
			if (cancelled()) throw new TaskLedgerError("denied");
			return result;
		},
	};
}
