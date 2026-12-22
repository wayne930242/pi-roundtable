import type { SQL } from "bun";
import { type Static, Type } from "typebox";
import type { AgentTurnScope } from "../../domain/sessions.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import { ToolRefusal } from "../../plugin-api/tool-turn.ts";
import {
	bindActor,
	coordinatorIdentity,
	FixedEntryConflict,
	type LedgerHost,
} from "./access.ts";
import { campaignAccess } from "./campaign-access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError } from "./ledger.ts";
import type { TaskLedger } from "./ledger-port.ts";
import { PageCursors } from "./list-pages.ts";
import { onBoard, todoAccess } from "./todo-access.ts";
import type { todoDispatch } from "./todo-dispatch.ts";
import type { Todo } from "./todo-records.ts";
import { todoOperations } from "./todos.ts";
import { campaignTurn } from "./turn-requests.ts";

const field = Type.String({ minLength: 1 });
const parameters = Type.Object(
	{
		action: Type.String({ enum: ["list", "get", "create", "assign", "start"] }),
		taskId: field,
		conversationId: Type.Optional(field),
		query: Type.Optional(Type.String()),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		cursor: Type.Optional(field),
		id: Type.Optional(field),
		version: Type.Optional(Type.Integer({ minimum: 1 })),
		title: Type.Optional(field),
		assignee: Type.Optional(field),
		dependsOn: Type.Optional(Type.Array(field)),
		requestId: Type.Optional(field),
	},
	{ additionalProperties: false },
);
const description =
	"Use taskId and conversationId from task_get for one campaign. Omit conversationId only for a standing board. List unfinished todos with action=list (optional title query, limit 1–100, default 10; repeat filters with cursor). Get one by id. Create in an open campaign with title, assignee and optional dependsOn (todo IDs). Assign or reassign with id, version and assignee. Neither action starts work. Only when the owner explicitly asks, start one assigned item with id, version and a fresh UUID v4 requestId. Reuse that requestId on retry; a spent request cannot run twice. An answer does not complete the item.";

type Input = Static<typeof parameters>;
function required(value?: string) {
	if (!value || !text(value).trim()) throw new TaskLedgerError("invalid");
	return value;
}

// Keep the model's contract independent of owner-only board projections.
function receipt(todo?: Todo) {
	if (!todo) throw new TaskLedgerError("denied");
	return {
		id: todo.id,
		version: todo.version,
		title: todo.title,
		assignee: todo.assignee,
		assignmentVersion: todo.assignmentVersion,
		progress: todo.progress,
		dependencies: todo.dependencies,
		unmetDependencies: todo.unmetDependencies,
		result: todo.result,
	};
}

/** Use the same turn actor, item operations and dispatch reservations as forTurn.
 * Only this registration can supply direct speech and a synchronous session veto. */
export function coordinatorTodoTool(
	sql: SQL,
	host: LedgerHost,
	ledger: TaskLedger,
	dispatch: ReturnType<typeof todoDispatch>,
) {
	const pages = new PageCursors<string>();
	const generations = new WeakMap<AgentTurnScope, string>();
	async function invoke(turn: ToolTurn, input: Input, live: () => boolean) {
		const { speaker: reader, agent } = turn;
		if (
			!host.campaigns ||
			!reader?.id ||
			!agent ||
			turn.provenance ||
			!live() ||
			campaignTurn.getStore() ||
			dispatch.bind(turn)
		)
			throw new TaskLedgerError("denied");
		const speaker = reader.id;
		const identity = coordinatorIdentity(turn.channel, reader);
		const authorize = bindActor(host, reader, turn);
		const transaction: Parameters<typeof todoAccess>[0] = async (operation) => {
			const verify = await authorize();
			return sql.begin(async (tx) => {
				const actor = await verify(tx);
				if (!actor.manager || !actor.agent || !actor.generation)
					throw new TaskLedgerError("denied");
				// A cached room must not bridge deletion and reuse of a coordinator name.
				const pinned = generations.get(agent);
				if (pinned && pinned !== actor.generation)
					throw new TaskLedgerError("denied");
				generations.set(agent, actor.generation);
				return operation(tx, actor);
			});
		};
		const taskId = required(input.taskId);
		const conversationId =
			input.conversationId === undefined
				? null
				: required(input.conversationId);
		const board = { taskId, conversationId };
		const access = todoAccess(
			transaction,
			campaignAccess(ledger, turn.signal),
			pages,
			speaker,
			identity,
		);
		const run: typeof access = (target, lock, operation) =>
			access(target, lock, async (scope) => {
				if (!(await onBoard(scope, target, board)) || !live())
					throw new TaskLedgerError("denied");
				const result = await operation(scope);
				if (!live()) throw new TaskLedgerError("denied");
				return result;
			});
		const book = todoOperations(host, run);
		function only(...keys: (keyof Input)[]) {
			const allowed = new Set<string>([
				"action",
				"taskId",
				"conversationId",
				...keys,
			]);
			if (Object.keys(input).some((key) => !allowed.has(key)))
				throw new TaskLedgerError("invalid");
		}
		switch (input.action) {
			case "list": {
				only("query", "limit", "cursor");
				const { query, limit = 10, cursor } = input;
				const page = conversationId
					? await book.listTodosPage?.({ conversationId, query, limit, cursor })
					: await book.listStandingTodosPage?.({
							taskId,
							query,
							limit,
							cursor,
						});
				if (!page) throw new TaskLedgerError("denied");
				return JSON.stringify({
					todos: page.todos.map(receipt),
					more: page.more,
					cursor: page.cursor,
				});
			}
			case "get":
				only("id");
				return JSON.stringify(receipt(await book.todo?.(required(input.id))));
			case "create": {
				only("title", "assignee", "dependsOn");
				if (!conversationId) throw new TaskLedgerError("invalid");
				const { title, assignee, dependsOn } = input;
				return JSON.stringify(
					receipt(
						await book.createTodo?.({
							conversationId,
							title: required(title),
							assignee: required(assignee),
							dependsOn,
						}),
					),
				);
			}
			case "assign":
			case "start": {
				const id = required(input.id);
				const { version } = input;
				if (version === undefined) throw new TaskLedgerError("invalid");
				if (input.action === "assign") {
					only("id", "version", "assignee");
					return JSON.stringify(
						receipt(
							await book.assignTodo?.(
								{ id, version },
								required(input.assignee),
							),
						),
					);
				}
				only("id", "version", "requestId");
				const requestId = required(input.requestId);
				const { startTodo } = dispatch.controls(run, speaker, identity, {
					signal: turn.signal,
					async recheck() {
						if (!live()) throw new TaskLedgerError("denied");
					},
					veto: () => !live(),
				});
				if (!startTodo) throw new TaskLedgerError("denied");
				const status = await startTodo({ id, version }, requestId).catch(
					(error: unknown) => {
						if (!(error instanceof FixedEntryConflict)) throw error;
						if (!live()) throw new TaskLedgerError("denied");
						throw new ToolRefusal(
							"The assignee is now a fixed entry. Reassign this todo to an eligible knight before starting it.",
						);
					},
				);
				if (!live()) throw new TaskLedgerError("denied");
				// Inference outlives the admission locks. Check the reader again before returning.
				return run({ id }, "read", async () =>
					JSON.stringify({ id, version, requestId, status }),
				);
			}
			default:
				throw new TaskLedgerError("invalid");
		}
	}
	return { description, parameters, invoke };
}
