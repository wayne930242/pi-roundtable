import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor } from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import { PageCursors } from "./list-pages.ts";
import type { TodoScope } from "./todo-access.ts";
import { assignments } from "./todo-assignments.ts";
import { discussion, selection } from "./todo-records.ts";

type Bind = NonNullable<TaskLedgerView["ownerCompletedTodos"]>;
type Completed = Awaited<ReturnType<ReturnType<Bind>["get"]>>;
type Transaction = <T>(
	operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
) => Promise<T>;
interface Position {
	stamp: string;
	boundary: string;
	snapshot: string;
}
interface Scope {
	tx: TransactionSQL;
	actor: Actor;
	taskId: string;
}

/** Number every dispatch before restricting the result set. An isolated item turn
 * has an originating campaign but no completing one. Only the final assignee can
 * store a result and assignment is immutable thereafter, including old receipts. */
async function read(
	{ tx, actor, taskId }: Scope,
	filter: { id: string } | { query: string; after?: Position },
	limit: number,
) {
	const after = "query" in filter ? filter.after : undefined;
	// A new result can belong to an old item. Fence the immutable completed row
	// itself, not its creation ordinal or its source campaign's admission time.
	const accessible = tx`WITH outings AS (
		SELECT e.conversation_id, (row_number() OVER (ORDER BY c.dispatch_order))::int AS number
		FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
		WHERE e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${taskId}
	) SELECT t.*, s.number AS source_number, f.conversation_id AS finishing, f.number AS completion_number,
		count(*) OVER ()::int AS total
		FROM ledger_todos t JOIN outings s ON s.conversation_id=t.conversation_id
		LEFT JOIN outings f ON f.conversation_id=t.completion_conversation_id
		WHERE t.result IS NOT NULL
		${"id" in filter ? tx`AND t.id=${filter.id}` : tx`AND (strpos(lower(t.title),lower(${filter.query}))>0 OR strpos(lower(t.result),lower(${filter.query}))>0)`}
		${
			after
				? tx`AND age(t.xmin) > age(pg_snapshot_xmax(${after.snapshot}::pg_snapshot)::xid)
			AND t.xmin NOT IN (SELECT pg_snapshot_xip(${after.snapshot}::pg_snapshot)::xid)`
				: tx``
		}`;
	const fields = tx`, i.assignee AS "completedBy", i.conversation_id AS "sourceConversationId",
		i.source_number AS "sourceNumber", i.finishing AS "completionConversationId", i.completion_number AS "completionNumber",
		${taskId}::text AS "taskId", i.total, i.completed_at::text AS stamp, pg_current_snapshot()::text AS snapshot`;
	const rows: (Completed & Position & { total: number })[] = await tx`
		${selection({ tx, accessible, actor, ownerDetails: true }, fields)}
		${after ? tx`WHERE (i.completed_at,i.ordinal) < (${after.stamp}::timestamptz,${after.boundary}::bigint)` : tx``}
		ORDER BY i.completed_at DESC,i.ordinal DESC LIMIT ${limit + 1}`;
	const last = rows.length > limit ? rows[limit - 1] : undefined;
	return {
		todos: rows
			.slice(0, limit)
			.map(({ boundary, stamp, snapshot, total, ...item }) => item),
		total: rows[0]?.total ?? 0,
		next: last && {
			boundary: last.boundary,
			stamp: last.stamp,
			snapshot: after?.snapshot ?? last.snapshot,
		},
	};
}

async function exact(scope: Scope, id: string) {
	const [item] = (await read(scope, { id }, 1)).todos;
	if (!item) throw new TaskLedgerError("denied");
	return item;
}

export class CompletedTodos {
	readonly #pages = new PageCursors<Position>();
	readonly #details = new PageCursors<string>();

	bind(
		transaction: Transaction,
		speaker: string | undefined,
		identity: IdentityRef | undefined,
	): Bind {
		const pages = this.#pages,
			details = this.#details;
		return (guard) => {
			const taskId = text(guard.taskId);
			const checkSession = guard.checkSession.bind(guard),
				veto = guard.veto.bind(guard);
			function run<T>(op: (scope: Scope) => Promise<T>) {
				return transaction(async (tx, actor) => {
					if (actor.agent !== null) throw new TaskLedgerError("denied");
					const [task] =
						await tx`SELECT 1 FROM ledger_tasks WHERE team_id=${actor.team}
						AND owner_id=${actor.owner} AND id=${taskId} FOR SHARE`;
					if (
						!task ||
						!(await lockOwner(tx, actor.owner, identity)) ||
						!(await checkSession(tx)) ||
						veto()
					)
						throw new TaskLedgerError("denied");
					const result = await op({ tx, actor, taskId });
					if (veto()) throw new TaskLedgerError("denied");
					return result;
				});
			}
			function detail(scope: Scope): Pick<TodoScope, "tx" | "page"> {
				return {
					tx: scope.tx,
					page: (filters, size, token) =>
						details.open(
							scope.actor,
							speaker,
							identity,
							{ taskId, filters },
							size,
							token,
						),
				};
			}
			return {
				async get(id) {
					text(id);
					return run((scope) => exact(scope, id));
				},
				async list(input) {
					if (!input) throw new TaskLedgerError("invalid");
					const { query = "", limit, cursor } = input;
					text(query);
					return run(async (scope) => {
						const { after, finish } = pages.open(
							scope.actor,
							speaker,
							identity,
							{ taskId, query },
							limit,
							cursor,
						);
						const { next, ...page } = await read(
							scope,
							{ query, after },
							limit,
						);
						return { ...page, ...finish(next) };
					});
				},
				async discussion(input) {
					if (!input) throw new TaskLedgerError("invalid");
					const { id, limit, cursor } = input;
					text(id);
					return run(async (scope) =>
						discussion(detail(scope), await exact(scope, id), limit, cursor),
					);
				},
				async assignments(input) {
					if (!input) throw new TaskLedgerError("invalid");
					const { id, limit, cursor } = input;
					text(id);
					return run(async (scope) =>
						assignments(detail(scope), await exact(scope, id), limit, cursor),
					);
				},
			};
		};
	}
}
