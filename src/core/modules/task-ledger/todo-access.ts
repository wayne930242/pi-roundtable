import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor } from "./access.ts";
import type { campaignAccess } from "./campaign-access.ts";
import { TaskLedgerError } from "./ledger.ts";
import type { PageCursors } from "./list-pages.ts";
import type { ItemActor, ItemTurn } from "./todo-dispatch.ts";
import { campaignTurn } from "./turn-requests.ts";

type Target = { id: string } | { conversationId: string };
type Transaction = <T>(
	operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
) => Promise<T>;
type Reader = Actor | ItemActor;

/** One predicate for boards, individual items, dependencies, comments and
 * write receipts. A dedicated turn has no board, even for the same knight. */
function visible(tx: TransactionSQL, actor: Reader, conversationId: string) {
	const items = tx`SELECT * FROM ledger_todos WHERE conversation_id = ${conversationId}`;
	if (actor.manager) return items;
	const own = tx`${items} AND assignee=${actor.agent} AND assignee_generation=${actor.generation}`;
	if ("itemId" in actor)
		return tx`${own} AND id=${actor.itemId} AND assignment_version=${actor.assignmentVersion}`;
	return tx`${own} AND assigned_after < (SELECT admission FROM ledger_turn_requests
		WHERE conversation_id=${conversationId} AND lease=${campaignTurn.getStore()?.lease ?? null})`;
}

export interface TodoScope {
	tx: TransactionSQL;
	actor: Reader;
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
	itemTurn?: ItemTurn,
) {
	return function run<T>(
		target: Target,
		lock: "read" | "write",
		operation: (scope: TodoScope) => Promise<T>,
	) {
		async function start(tx: TransactionSQL, actor: Reader) {
			if (
				"itemId" in actor &&
				(!("id" in target) || target.id !== actor.itemId)
			)
				throw new TaskLedgerError("denied");
			const locator =
				"id" in target
					? tx`(SELECT conversation_id FROM ledger_todos WHERE id=${target.id})`
					: tx`${target.conversationId}`;
			const [source]: { conversationId: string; active: boolean }[] = await tx`
				SELECT e.conversation_id AS "conversationId", (t.status='open' AND t.assignment_version=e.assignment_version) AS active
				FROM ledger_tasks t JOIN ledger_events e ON e.task_id=t.id AND e.team_id=t.team_id AND e.owner_id=t.owner_id
				JOIN ledger_campaigns c ON c.conversation_id=e.conversation_id
				WHERE t.team_id=${actor.team} AND t.owner_id=${actor.owner} AND e.conversation_id=${locator}
				${"conversationId" in actor ? tx`AND e.conversation_id=${actor.conversationId}` : tx``}
				${lock === "write" ? tx`FOR UPDATE OF t` : tx`FOR SHARE OF t`}`;
			const login = actor.manager
				? identity
				: itemTurn
					? itemTurn.identity
					: campaign.identity;
			if (
				!source ||
				("itemId" in actor && !source.active) ||
				((actor.manager || itemTurn) &&
					!(await lockOwner(tx, actor.owner, login)))
			)
				throw new TaskLedgerError("denied");
			// Archive and restore can leave both assignment and definition unchanged.
			// Check the original admission in a fresh snapshot under both locks.
			if (itemTurn) await itemTurn.check(tx);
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
					pages.open(actor, speaker, login, filters, limit, cursor),
			});
		}
		if (itemTurn) return itemTurn.run(start);
		return transaction((tx, actor) =>
			actor.manager ? start(tx, actor) : campaign.run(tx, actor, lock, start),
		);
	};
}
