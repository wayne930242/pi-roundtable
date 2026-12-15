import { AsyncLocalStorage } from "node:async_hooks";
import type { TransactionSQL } from "bun";
import type { TaskTurnGuard } from "../../domain/task-turn-guard.ts";
import type { Actor, LedgerHost } from "./access.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import { managerSession } from "./reads.ts";

interface Publication {
	manager: TaskLedgerView;
	id: string;
	lease: string;
	check(version: number): void;
	used: boolean;
}

// Scope just the original view's call to startRun. Neither an unrelated publisher nor a
// copied manager can supply a reservation. A nested start is always a separate takeover.
const publication = new AsyncLocalStorage<Publication>();

export function claimPublication(manager: TaskLedgerView, id: string) {
	const issued = publication.getStore();
	if (!issued || issued.manager !== manager || issued.id !== id || issued.used)
		return;
	issued.used = true;
	return issued;
}

/** All publishers, including direct startRun calls, revoke prior unpublished work under the
 * same task and definition locks used by the card writer. A revoked claim cannot republish. */
export async function beginPublication(
	tx: TransactionSQL,
	id: string,
	version: number,
	issued?: Publication,
) {
	const pending: { lease: string }[] =
		await tx`UPDATE ledger_turn_requests SET pending = false
		WHERE conversation_id = ${id} AND pending RETURNING lease`;
	if (!issued) return;
	issued.check(version);
	if (!pending.some((row) => row.lease === issued.lease))
		throw new TaskLedgerError("denied");
}

export function turnGuard(
	host: LedgerHost,
	ledger: object,
	manager: TaskLedgerView,
	leases: WeakMap<object, string>,
	run: <T>(
		operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
	) => Promise<T>,
): TaskTurnGuard {
	return {
		ledger,
		async reserve(principal, taskId, id, requestId) {
			const lease = crypto.randomUUID();
			const lock = async (tx: TransactionSQL, actor: Actor) => {
				if (actor.owner !== principal) throw new TaskLedgerError("denied");
				const row = await managerSession(tx, host, actor, id, "write");
				return row?.id === taskId ? row : undefined;
			};
			await run(async (tx, actor) => {
				if (!(await lock(tx, actor))) throw new TaskLedgerError("denied");
				const [inserted] =
					await tx`INSERT INTO ledger_turn_requests (conversation_id, request_id, lease)
					VALUES (${id}, ${requestId}, ${lease}) ON CONFLICT DO NOTHING RETURNING 1`;
				if (!inserted) throw new TaskLedgerError("conflict");
			});
			return {
				async publish(check) {
					const handle = await publication.run(
						{ manager, id, lease, check, used: false },
						() => manager.startRun(id),
					);
					// Never even attempt failure settlement through a substituted handle.
					if (leases.get(handle) !== lease) throw new TaskLedgerError("denied");
					return handle;
				},
				decide(handle, effect) {
					return run(async (tx, actor) => {
						const row = await lock(tx, actor);
						if (!row || (handle && leases.get(handle) !== lease)) return false;
						const [current]: { pending: boolean }[] =
							await tx`SELECT r.pending FROM ledger_turn_requests r
							LEFT JOIN ledger_status_cards c ON c.conversation_id = r.conversation_id
							WHERE r.conversation_id = ${id} AND r.lease = ${lease}
							AND (c.lease = r.lease OR (${!handle} AND r.pending))`;
						// No await here. The callback commits to dispatch or signals only this invocation.
						if (!current || !effect(row.version)) return false;
						// A successful prepublication Stop retires the reservation before its
						// acknowledgement. A running Stop must leave the card and lease alone.
						if (!handle && current.pending)
							await tx`UPDATE ledger_turn_requests SET pending = false WHERE lease = ${lease}`;
						return true;
					});
				},
			};
		},
	};
}
