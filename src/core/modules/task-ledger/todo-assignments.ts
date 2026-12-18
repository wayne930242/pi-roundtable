import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { OwnerBoard, TodoScope, todoAccess } from "./todo-access.ts";
import { assignmentActor, one, type Todo } from "./todo-records.ts";

type Page = NonNullable<
	ReturnType<NonNullable<TaskLedgerView["ownerTodos"]>>["assignments"]
>;
type Assignment = Awaited<ReturnType<Page>>["assignments"][number];

/** The task lock covers the item mutation and this snapshot. Use the stored
 * assignment revision and timestamp, not a second clock or a client label. */
export async function recordAssignment(
	{ tx, actor }: TodoScope,
	id: string,
	previous: string | null,
) {
	const kind =
		actor.agent === null ? "owner" : actor.manager ? "coordinator" : "worker";
	const [saved] = await tx`INSERT INTO ledger_todo_assignments
		(item_id,assignment_version,at,actor_kind,agent,previous_assignee,assignee)
		SELECT id,assignment_version,CASE WHEN assignment_version=1 THEN created_at ELSE activity_at END,
			${kind},${actor.agent},${previous},assignee FROM ledger_todos WHERE id=${id}
		RETURNING assignment_version`;
	if (!saved) throw new TaskLedgerError("conflict");
}

/** Only call with the exact item read inside the owner's guarded transaction.
 * Later assignments always have higher versions, even across progress updates. */
export async function assignments(
	{ tx, page }: Pick<TodoScope, "tx" | "page">,
	{ id }: Todo,
	limit: number,
	cursor?: string,
) {
	const { after, finish } = page({ assignments: id }, limit, cursor);
	const rows: Assignment[] =
		await tx`SELECT assignment_version AS "assignmentVersion",
		${assignmentActor(tx)} AS actor, previous_assignee AS "previousAssignee", assignee, at
		FROM ledger_todo_assignments WHERE item_id=${id}
		${after ? tx`AND assignment_version < ${after}::integer` : tx``}
		ORDER BY assignment_version DESC LIMIT ${limit + 1}`;
	return {
		assignments: rows.slice(0, limit),
		...finish(
			rows.length > limit
				? rows[limit - 1]?.assignmentVersion.toString()
				: undefined,
		),
	};
}

export function boardAssignments(
	run: ReturnType<typeof todoAccess>,
	board: OwnerBoard,
): Page {
	return async (input) => {
		const id = text(input?.id);
		const { limit, cursor } = input;
		return run({ id }, "read", async (scope) =>
			assignments(
				{
					tx: scope.tx,
					page: (filters, size, token) =>
						scope.page(
							{
								taskId: board.taskId,
								conversationId: board.conversationId,
								filters,
							},
							size,
							token,
						),
				},
				await one(scope, id),
				limit,
				cursor,
			),
		);
	};
}
