import { assignmentGeneration, type LedgerHost } from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError } from "./ledger.ts";
import type { TodoScope, todoAccess } from "./todo-access.ts";
import { recordAssignment } from "./todo-assignments.ts";
import {
	board,
	comment,
	discussion,
	one,
	type Todo,
	type Todos,
} from "./todo-records.ts";

function required(value: string) {
	if (!text(value).trim()) throw new TaskLedgerError("invalid");
	return value;
}

function revision(value: number) {
	if (!Number.isSafeInteger(value) || value < 1)
		throw new TaskLedgerError("invalid");
	return value;
}

function note(input: Todo["progress"]): Todo["progress"] {
	const status = input?.status;
	switch (status) {
		case "pending":
			return { status };
		case "working":
		case "blocked":
			return { status, text: required(input.text) };
		case "waiting":
			return { status, who: required(input.who), what: required(input.what) };
		default:
			throw new TaskLedgerError("invalid");
	}
}

function writable(scope: TodoScope, item?: Todo, version?: number) {
	if (!scope.open || (item && item.result !== null))
		throw new TaskLedgerError("transition");
	if (version !== undefined && item?.version !== version)
		throw new TaskLedgerError("conflict");
}

async function recipient(scope: TodoScope, host: LedgerHost, name: string) {
	const { actor, tx } = scope;
	if (!actor.manager && name !== actor.agent)
		throw new TaskLedgerError("denied");
	const current = await assignmentGeneration(tx, host, actor.team, name);
	if (!actor.manager && current !== actor.generation)
		throw new TaskLedgerError("denied");
	return current;
}

export function todoOperations(
	host: LedgerHost,
	run: ReturnType<typeof todoAccess>,
): Todos {
	const reads: Todos = {
		async todo(id) {
			required(id);
			return run({ id }, "read", (scope) => one(scope, id));
		},
		async listTodosPage(input) {
			if (!input) throw new TaskLedgerError("invalid");
			const {
				conversationId,
				limit,
				cursor,
				query = "",
				history = false,
			} = input;
			required(conversationId);
			text(query);
			if (typeof history !== "boolean") throw new TaskLedgerError("invalid");
			return run({ conversationId }, "read", (scope) =>
				board(scope, query, history, limit, cursor),
			);
		},
		async listStandingTodosPage(input) {
			const taskId = required(input?.taskId);
			const { limit, cursor, query = "" } = input;
			text(query);
			return run({ taskId }, "read", (scope) =>
				board(scope, query, false, limit, cursor),
			);
		},
		async todoDiscussionPage(input) {
			if (!input) throw new TaskLedgerError("invalid");
			const { id, limit, cursor } = input;
			required(id);
			return run({ id }, "read", async (scope) =>
				discussion(scope, await one(scope, id), limit, cursor),
			);
		},
	};
	if (!host.campaigns) return reads;
	return {
		...reads,
		async createTodo(input) {
			if (!input) throw new TaskLedgerError("invalid");
			const { conversationId, title, assignee, dependsOn = [] } = input;
			required(conversationId);
			required(title);
			required(assignee);
			if (!Array.isArray(dependsOn)) throw new TaskLedgerError("invalid");
			const deps = Array.from(dependsOn, required);
			if (new Set(deps).size !== deps.length)
				throw new TaskLedgerError("invalid");
			return run({ conversationId }, "write", async (scope) => {
				writable(scope);
				const { tx, accessible, standing } = scope;
				const assigned = await recipient(scope, host, assignee);
				const id = crypto.randomUUID();
				await tx`INSERT INTO ledger_todos(id,conversation_id,title,assignee,assignee_generation,standing_request_id)
					VALUES (${id},${conversationId},${title},${assignee},${assigned},${standing})`;
				await recordAssignment(scope, id, null);
				if (deps.length) {
					const linked =
						await tx`INSERT INTO ledger_todo_dependencies(conversation_id,item_id,prerequisite)
						SELECT ${conversationId},${id},p.id FROM (${accessible}) p
						WHERE p.id IN ${tx(deps)} AND p.conversation_id=${conversationId} RETURNING prerequisite`;
					const carried =
						standing && linked.length < deps.length
							? await tx`INSERT INTO ledger_standing_dependencies(request_id,item_id,prerequisite)
						SELECT ${standing},${id},p.id FROM (${accessible}) p
						WHERE p.id IN ${tx(deps)} AND p.conversation_id<>${conversationId} RETURNING prerequisite`
							: [];
					if (linked.length + carried.length !== deps.length)
						throw new TaskLedgerError("denied");
				}
				return one(scope, id);
			});
		},
		async assignTodo(input, assignee) {
			const id = required(input?.id);
			const version = revision(input.version);
			required(assignee);
			return run({ id }, "write", async (scope) => {
				if (!scope.actor.manager) throw new TaskLedgerError("denied");
				const previous = await one(scope, id);
				writable(scope, previous, version);
				const { tx, actor, taskId } = scope;
				const assigned = await recipient(scope, host, assignee);
				await tx`UPDATE ledger_todos SET assignee=${assignee},assignee_generation=${assigned},
					version=version+1, assignment_version=version+1, activity_at=clock_timestamp(),
					assigned_after=(SELECT coalesce(max(r.admission),0) FROM ledger_turn_requests r
						JOIN ledger_events e USING (conversation_id)
						WHERE e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${taskId})
					WHERE id=${id}`;
				await recordAssignment(scope, id, previous.assignee);
				return one(scope, id);
			});
		},
		async reportTodo(input, progress) {
			const id = required(input?.id);
			const version = revision(input.version);
			const value = note(progress);
			return run({ id }, "write", async (scope) => {
				writable(scope, await one(scope, id), version);
				await scope.tx`UPDATE ledger_todos SET progress=${value}::jsonb, version=version+1, activity_at=clock_timestamp() WHERE id=${id}`;
				return one(scope, id);
			});
		},
		async completeTodo(input, result) {
			const id = required(input?.id);
			const version = revision(input.version);
			required(result);
			return run({ id }, "write", async (scope) => {
				if (scope.actor.manager) throw new TaskLedgerError("denied");
				const item = await one(scope, id);
				if (item.result !== null) {
					if (item.result !== result || item.version !== version + 1)
						throw new TaskLedgerError("conflict");
					return item;
				}
				writable(scope, item, version);
				if (item.unmetDependencies) throw new TaskLedgerError("transition");
				// Item turns resolve through the source board but have no campaign grant.
				const campaign =
					"conversationId" in scope.actor ? scope.actor.conversationId : null;
				await scope.tx`UPDATE ledger_todos SET result=${result},completed_at=clock_timestamp(),version=version+1,
					completion_conversation_id=${campaign},
					activity_at=clock_timestamp() WHERE id=${id}`;
				return one(scope, id);
			});
		},
		async commentTodo(input, body) {
			const id = required(input?.id);
			const assignment = revision(input.assignmentVersion);
			required(body);
			return run({ id }, "write", async (scope) => {
				const item = await one(scope, id);
				writable(scope, item);
				if (item.assignmentVersion !== assignment)
					throw new TaskLedgerError("conflict");
				return comment(scope, item, body);
			});
		},
	};
}
