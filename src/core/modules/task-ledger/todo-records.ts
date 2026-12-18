import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { TodoScope } from "./todo-access.ts";

export type Todos = Pick<
	TaskLedgerView,
	| "todo"
	| "listTodosPage"
	| "listStandingTodosPage"
	| "createTodo"
	| "assignTodo"
	| "reportTodo"
	| "completeTodo"
	| "commentTodo"
	| "todoDiscussionPage"
>;
export type Todo = Awaited<ReturnType<NonNullable<Todos["todo"]>>>;
export type Comment = Awaited<ReturnType<NonNullable<Todos["commentTodo"]>>>;

export function assignmentActor(tx: TodoScope["tx"]) {
	return tx`jsonb_strip_nulls(jsonb_build_object('kind', actor_kind, 'agent', agent))`;
}

/** All visible fields of a single item. A dependency can prevent completion
 * without conferring access to the prerequisite or its discussion. */
export function selection(
	{
		tx,
		accessible,
		actor,
		ownerDetails,
	}: Pick<TodoScope, "tx" | "accessible" | "actor" | "ownerDetails">,
	extra = tx``,
) {
	return tx`WITH visible AS NOT MATERIALIZED (${accessible})
		SELECT i.id, i.title, i.version, i.assignee, i.assignment_version AS "assignmentVersion",
			i.progress, i.thread_id AS "threadId", i.created_at AS "createdAt",
			i.result, i.completed_at AS "completedAt", i.ordinal::text AS boundary,
			deps.dependencies, deps.unmet AS "unmetDependencies"
			${
				ownerDetails
					? tx`, (SELECT count(*)::int FROM ledger_todo_comments WHERE thread_id=i.thread_id) AS "commentCount",
				(SELECT ${assignmentActor(tx)}
				FROM ledger_todo_assignments WHERE item_id=i.id AND assignment_version=1) AS "createdBy"`
					: tx``
			}
			${extra}
		FROM visible i CROSS JOIN LATERAL (
			SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'satisfied', d.result IS NOT NULL)
				ORDER BY d.ordinal) ${actor.manager ? tx`` : tx`FILTER (WHERE v.id IS NOT NULL)`}, '[]'::jsonb) AS dependencies,
				(count(*) FILTER (WHERE d.result IS NULL))::int AS unmet
			FROM (
				SELECT prerequisite FROM ledger_todo_dependencies WHERE item_id = i.id
				UNION ALL SELECT prerequisite FROM ledger_standing_dependencies WHERE item_id = i.id
			) e JOIN ledger_todos d ON d.id = e.prerequisite
			${actor.manager ? tx`` : tx`LEFT JOIN visible v ON v.id = d.id`}
		) deps`;
}

type Row = Todo & { boundary: string };
function item({ boundary, ...todo }: Row): Todo {
	return todo;
}

export async function one(scope: TodoScope, id: string) {
	const [row]: Row[] = await scope.tx`${selection(scope)} WHERE i.id = ${id}`;
	if (!row) throw new TaskLedgerError("denied");
	return item(row);
}

/** Each insertion takes the campaign's task lock before allocating its ordinal.
 * Later inserts always precede this page, even with identical timestamps. */
export async function board(
	scope: TodoScope,
	query: string,
	history: boolean,
	limit: number,
	cursor?: string,
) {
	const { tx, conversationId, standing, open, page } = scope;
	const { after, finish } = page(
		{ conversationId, standing, query, history },
		limit,
		cursor,
	);
	const matches = tx`${history ? tx`true` : tx`${open} AND i.result IS NULL`}
		AND strpos(lower(i.title),lower(${query})) > 0`;
	const [count]: { total: number }[] = scope.ownerDetails
		? await tx`SELECT count(*)::int AS total FROM (${scope.accessible}) i WHERE ${matches}`
		: [];
	const rows: Row[] = await tx`${selection(scope)} WHERE ${matches}
		${after ? tx`AND i.ordinal < ${after}::bigint` : tx``}
		ORDER BY i.ordinal DESC LIMIT ${limit + 1}`;
	return {
		...(count && { total: count.total }),
		todos: rows.slice(0, limit).map(item),
		...finish(rows.length > limit ? rows[limit - 1]?.boundary : undefined),
	};
}

export async function discussion(
	scope: Pick<TodoScope, "tx" | "page">,
	todo: Todo,
	limit: number,
	cursor?: string,
) {
	const { tx, page } = scope;
	const { id, threadId, assignmentVersion } = todo;
	const { after, finish } = page({ id, assignmentVersion }, limit, cursor);
	const rows: (Comment & { boundary: string })[] =
		threadId === null
			? []
			: await tx`
		SELECT thread_id AS "threadId", id, agent, body AS text, at, ordinal::text AS boundary
		FROM ledger_todo_comments WHERE thread_id = ${threadId}
		${after ? tx`AND ordinal < ${after}::bigint` : tx``}
		ORDER BY ordinal DESC LIMIT ${limit + 1}`;
	return {
		threadId,
		comments: rows.slice(0, limit).map(({ boundary, ...comment }) => comment),
		...finish(rows.length > limit ? rows[limit - 1]?.boundary : undefined),
	};
}

export async function comment(
	{ tx, actor }: TodoScope,
	todo: Todo,
	body: string,
) {
	const threadId = todo.threadId ?? crypto.randomUUID();
	await tx`UPDATE ledger_todos SET thread_id = ${threadId}, activity_at=clock_timestamp() WHERE id = ${todo.id}`;
	const [created]: Comment[] =
		await tx`INSERT INTO ledger_todo_comments(id,thread_id,agent,body)
		VALUES (${crypto.randomUUID()},${threadId},${actor.agent},${body})
		RETURNING thread_id AS "threadId", id, agent, body AS text, at`;
	if (!created) throw new TaskLedgerError("conflict");
	return created;
}
