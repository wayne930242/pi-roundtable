import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor } from "./access.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";

type ReadRows = NonNullable<TaskLedgerView["ownerStandingRows"]>;

/** Only the surface knows which draft sources are readable. Its filtered page
 * is still just a selection, never authority over another principal's tasks. */
export function standingRows(
	transaction: <T>(
		read: (tx: TransactionSQL, actor: Actor) => Promise<T>,
	) => Promise<T>,
	identity?: IdentityRef,
): ReadRows {
	return (guard) => {
		const ids = [...new Set(guard.taskIds)];
		return transaction(async (tx, actor) => {
			if (
				actor.agent !== null ||
				!(await lockOwner(tx, actor.owner, identity)) ||
				!(await guard.checkSession(tx)) ||
				guard.veto()
			)
				throw new TaskLedgerError("denied");
			if (!ids.length) return [];
			// Aggregate separately: joining slots to items would multiply both counts.
			// All three values and the next instant come from the same snapshot.
			const rows: Awaited<ReturnType<ReadRows>> = await tx`
				WITH selected AS (
					SELECT id, version, assignment_version, standing_request_id AS request_id FROM ledger_tasks
					WHERE team_id=${actor.team} AND owner_id=${actor.owner} AND status='open'
					AND standing_request_id IS NOT NULL AND id IN ${tx(ids)}
				), timings AS (
					SELECT request_id, count(*)::int AS schedules,
						min(s.next_run) FILTER (WHERE s.assignment_version=t.assignment_version) AS due
					FROM selected t JOIN ledger_standing_schedules s USING (request_id)
					WHERE NOT s.removed GROUP BY request_id
				), outstanding AS (
					SELECT t.request_id, count(*)::int AS items FROM selected t
					JOIN ledger_todos i ON i.standing_request_id=t.request_id
					WHERE i.result IS NULL GROUP BY t.request_id
				)
				SELECT t.id AS "taskId", t.version, d.settings->>'timeZone' AS "timeZone", s.due AS "nextRun",
					coalesce(s.schedules,0) AS "scheduleCount", coalesce(o.items,0) AS "outstandingCount"
				FROM selected t JOIN ledger_standing_decisions d USING (request_id)
				LEFT JOIN timings s USING (request_id) LEFT JOIN outstanding o USING (request_id)
				WHERE d.status='confirmed'`;
			if (guard.veto()) throw new TaskLedgerError("denied");
			return rows;
		});
	};
}
