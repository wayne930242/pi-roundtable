import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor } from "./access.ts";
import type { campaignAccess } from "./campaign-access.ts";
import { TaskLedgerError } from "./ledger.ts";
import type { PageCursors } from "./list-pages.ts";
import { campaignTurn } from "./turn-requests.ts";

type Target = { id: string } | { conversationId: string };
type Transaction = <T>(
	operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
) => Promise<T>;

/** Authorization for board, single-item, dependencies, discussion and every
 * write receipt. Reassignment excludes even a still-running earlier dispatch. */
function visible(tx: TransactionSQL, actor: Actor, conversationId: string) {
	const items = tx`SELECT * FROM ledger_todos WHERE conversation_id = ${conversationId}`;
	if (actor.manager) return items;
	return tx`${items} AND assignee=${actor.agent} AND assignee_generation=${actor.generation}
		AND assigned_after < (SELECT admission FROM ledger_turn_requests
			WHERE conversation_id=${conversationId} AND lease=${campaignTurn.getStore()?.lease ?? null})`;
}

export interface TodoScope {
	tx: TransactionSQL;
	actor: Actor;
	conversationId: string;
	open: boolean;
	accessible: ReturnType<typeof visible>;
	page(
		filters: object,
		limit: number,
		cursor?: string,
	): ReturnType<PageCursors<string>["open"]>;
}

export function todoAccess(
	transaction: Transaction,
	campaign: ReturnType<typeof campaignAccess>,
	pages: PageCursors<string>,
	speaker: string | undefined,
	identity: IdentityRef | undefined,
) {
	return function run<T>(
		target: Target,
		lock: "read" | "write",
		operation: (scope: TodoScope) => Promise<T>,
	) {
		return transaction(async (tx, actor) => {
			async function start() {
				const locator =
					"id" in target
						? tx`(SELECT conversation_id FROM ledger_todos WHERE id=${target.id})`
						: tx`${target.conversationId}`;
				const [source]: { conversationId: string; active: boolean }[] =
					await tx`
					SELECT e.conversation_id AS "conversationId", (t.status='open' AND t.assignment_version=e.assignment_version) AS active
					FROM ledger_tasks t JOIN ledger_events e ON e.task_id=t.id AND e.team_id=t.team_id AND e.owner_id=t.owner_id
					JOIN ledger_campaigns c ON c.conversation_id=e.conversation_id
					WHERE t.team_id=${actor.team} AND t.owner_id=${actor.owner} AND e.conversation_id=${locator}
					${actor.manager ? tx`` : tx`AND e.conversation_id=${actor.conversationId}`}
					${lock === "write" ? tx`FOR UPDATE OF t` : tx`FOR SHARE OF t`}`;
				if (
					!source ||
					(actor.manager && !(await lockOwner(tx, actor.owner, identity)))
				)
					throw new TaskLedgerError("denied");
				// Closing may have committed while waiting on the task. Re-read after locking.
				const { conversationId, active } = source;
				const [closed] =
					await tx`SELECT 1 FROM ledger_campaign_closings WHERE conversation_id=${conversationId}`;
				return operation({
					tx,
					actor,
					conversationId,
					open: active && !closed,
					accessible: visible(tx, actor, conversationId),
					page: (filters, limit, cursor) =>
						pages.open(
							actor,
							speaker,
							actor.manager ? identity : campaign.identity,
							filters,
							limit,
							cursor,
						),
				});
			}
			return actor.manager ? start() : campaign.run(tx, actor, lock, start);
		});
	};
}
