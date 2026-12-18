import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor } from "./access.ts";
import type { campaignAccess } from "./campaign-access.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { PageCursors } from "./list-pages.ts";
import type { ItemActor, ItemTurn } from "./todo-dispatch.ts";
import { campaignTurn } from "./turn-requests.ts";

type Target = { id: string } | { conversationId: string } | { taskId: string };
type Transaction = <T>(
	operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
) => Promise<T>;
type Reader = Actor | ItemActor;

/** A board only adds the rows that actually transferred. An item's origin
 * never substitutes for the live campaign when checking its admission. */
function visible(
	tx: TransactionSQL,
	actor: Reader,
	conversationId: string | null,
	standing: string | null,
) {
	const items = tx`SELECT * FROM ledger_todos WHERE (conversation_id = ${conversationId}
		OR standing_request_id = ${standing})`;
	if (actor.manager) return items;
	const own = tx`${items} AND assignee=${actor.agent} AND assignee_generation=${actor.generation}`;
	if ("itemId" in actor)
		return tx`${own} AND id=${actor.itemId} AND assignment_version=${actor.assignmentVersion}`;
	return tx`${own} AND assigned_after < (SELECT admission FROM ledger_turn_requests
		WHERE conversation_id=${conversationId} AND lease=${campaignTurn.getStore()?.lease ?? null})`;
}

interface Source {
	taskId: string;
	conversationId: string | null;
	standing: string | null;
	open: boolean;
}
export interface TodoScope extends Source {
	ownerDetails?: true;
	tx: TransactionSQL;
	actor: Reader;
	accessible: ReturnType<typeof visible>;
	page(
		filters: object,
		limit: number,
		cursor?: string,
	): ReturnType<PageCursors<string>["open"]>;
}

async function resolve(
	tx: TransactionSQL,
	actor: Reader,
	target: Target,
	lock: "read" | "write",
): Promise<Source> {
	const mode = lock === "write" ? tx`FOR UPDATE OF t` : tx`FOR SHARE OF t`;
	const book = tx`t.team_id=${actor.team} AND t.owner_id=${actor.owner}`;
	if ("taskId" in target) {
		if (!actor.manager) throw new TaskLedgerError("denied");
		const [board]: Source[] =
			await tx`SELECT t.id AS "taskId", NULL::text AS "conversationId",
			t.standing_request_id AS standing, t.status='open' AS open FROM ledger_tasks t
			WHERE ${book} AND t.id=${target.taskId} AND t.standing_request_id IS NOT NULL ${mode}`;
		if (!board) throw new TaskLedgerError("denied");
		return board;
	}
	const locator =
		"conversationId" in target
			? tx`${target.conversationId}`
			: "conversationId" in actor
				? tx`${actor.conversationId}`
				: tx`(SELECT conversation_id FROM ledger_todos WHERE id=${target.id})`;
	const [source]: {
		taskId: string;
		conversationId: string;
		current: boolean;
		active: boolean;
		board: string | null;
	}[] = await tx`
		SELECT t.id AS "taskId", e.conversation_id AS "conversationId", t.assignment_version=e.assignment_version AS current,
			t.status='open' AS active, t.standing_request_id AS board
		FROM ledger_tasks t JOIN ledger_events e ON e.task_id=t.id AND e.team_id=t.team_id AND e.owner_id=t.owner_id
		JOIN ledger_campaigns c ON c.conversation_id=e.conversation_id
		WHERE ${book} AND e.conversation_id=${locator}
		${"conversationId" in actor ? tx`AND e.conversation_id=${actor.conversationId}` : tx``} ${mode}`;
	if (!source) throw new TaskLedgerError("denied");
	// A close, transfer, or reassignment may have committed while we waited.
	// Read membership in a fresh snapshot, never infer it from the task alone.
	const { taskId, conversationId, active, current, board } = source;
	const [closed] =
		await tx`SELECT 1 FROM ledger_campaign_closings WHERE conversation_id=${conversationId}`;
	const [member] = board
		? await tx`SELECT 1 FROM ledger_standing_outings
		WHERE conversation_id=${conversationId} AND request_id=${board}`
		: [];
	const standing = member ? board : null;
	// An explicit item turn or manager can continue a standing item between
	// outings. A closed campaign itself cannot make a new write.
	const [continuing] =
		standing && "id" in target && !("conversationId" in actor)
			? await tx`SELECT 1 FROM ledger_todos WHERE id=${target.id} AND standing_request_id=${standing}`
			: [];
	const authorized = active && (current || !!continuing);
	if ("itemId" in actor && !authorized) throw new TaskLedgerError("denied");
	return {
		taskId,
		conversationId,
		standing,
		open: authorized && (!closed || !!continuing),
	};
}

export type OwnerBoard = Parameters<
	NonNullable<TaskLedgerView["ownerTodos"]>
>[0];

/** Compare with the named board under the same task lock as the operation. An
 * item's origin and the board of a later outing can differ after transfer. */
export async function onBoard(
	{ tx, taskId, conversationId, standing }: TodoScope,
	target: Target,
	board: Pick<OwnerBoard, "taskId" | "conversationId">,
) {
	if (taskId !== board.taskId) return false;
	if (conversationId === board.conversationId) return true;
	if (!("id" in target) || !standing) return false;
	const [member] = await tx`SELECT 1 FROM ledger_todos
		WHERE id=${target.id} AND standing_request_id=${standing}
		AND ${
			board.conversationId === null
				? tx`true`
				: tx`EXISTS (
			SELECT 1 FROM ledger_standing_outings WHERE request_id=${standing}
			AND conversation_id=${board.conversationId})`
		}`;
	return !!member;
}

export function ownerBoard(
	run: ReturnType<typeof todoAccess>,
	board: OwnerBoard,
): ReturnType<typeof todoAccess> {
	return (target, lock, operation) =>
		run(target, lock, async (scope) => {
			if (
				scope.actor.agent !== null ||
				!(await onBoard(scope, target, board)) ||
				!(await board.checkSession(scope.tx)) ||
				board.veto()
			)
				throw new TaskLedgerError("denied");
			const value = await operation({ ...scope, ownerDetails: true });
			if (board.veto()) throw new TaskLedgerError("denied");
			return value;
		});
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
			const source = await resolve(tx, actor, target, lock);
			const login = actor.manager
				? identity
				: itemTurn
					? itemTurn.identity
					: campaign.identity;
			if (
				(actor.manager || itemTurn) &&
				!(await lockOwner(tx, actor.owner, login))
			)
				throw new TaskLedgerError("denied");
			if (itemTurn) await itemTurn.check(tx);
			return operation({
				tx,
				actor,
				...source,
				accessible: visible(tx, actor, source.conversationId, source.standing),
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
