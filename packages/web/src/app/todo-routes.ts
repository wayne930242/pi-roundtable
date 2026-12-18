import { TaskLedgerError, type TaskLedgerView } from "pi-roundtable";
import type {
	TaskCompletedTodosView,
	TaskCompletedTodoView,
	TaskStopView,
	TaskTodoAssignInput,
	TaskTodoCommentInput,
	TaskTodoCommentView,
	TaskTodoCreateInput,
	TaskTodoDiscussionView,
	TaskTodoStartInput,
	TaskTodoStopInput,
	TaskTodosView,
	TaskTodoTurnView,
	TaskTodoView,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { bodyOf, HttpError, optionalList, requiredText } from "./api-http.ts";
import { invalid, missing, only, revision, taskUuid } from "./task-http.ts";
import { type PageAccess, pageParameters, TaskCursors } from "./task-pages.ts";

type Board = ReturnType<NonNullable<TaskLedgerView["ownerTodos"]>>;
type Completed = ReturnType<NonNullable<TaskLedgerView["ownerCompletedTodos"]>>;
type Item = Awaited<ReturnType<NonNullable<Board["todo"]>>>;
type Comment = Awaited<ReturnType<NonNullable<Board["commentTodo"]>>>;

function progress({ progress }: Item): TaskTodoView["progress"] {
	const { status } = progress;
	switch (status) {
		case "pending":
			return { status };
		case "waiting":
			return { status, who: progress.who, what: progress.what };
		case "working":
		case "blocked":
			return { status, text: progress.text };
	}
}

function item(row: Item): TaskTodoView {
	return {
		id: row.id,
		title: row.title,
		assignee: row.assignee,
		version: row.version,
		assignmentVersion: row.assignmentVersion,
		threadId: row.threadId,
		...(row.commentCount !== undefined && { commentCount: row.commentCount }),
		createdAt: row.createdAt.toISOString(),
		progress: progress(row),
		dependencies: row.dependencies.map(({ id, satisfied }) => ({
			id,
			satisfied,
		})),
		unmetDependencies: row.unmetDependencies,
		...(row.result === null
			? { result: null, completedAt: null }
			: { result: row.result, completedAt: row.completedAt.toISOString() }),
	};
}
function completedItem(
	taskId: string,
	row: Awaited<ReturnType<Completed["get"]>>,
): TaskCompletedTodoView {
	if (row.taskId !== taskId) throw missing();
	const {
		result,
		completedAt,
		completedBy,
		sourceConversationId,
		sourceNumber,
		completionConversationId,
		completionNumber,
	} = row;
	return {
		...item(row),
		result,
		completedAt: completedAt.toISOString(),
		completedBy,
		sourceConversationId,
		sourceNumber,
		completionConversationId,
		completionNumber,
	};
}

export function supportsTodos(book: TaskLedgerView) {
	return !!(book.ownerTodos && book.ownerCompletedTodos && book.workScope);
}

function comment({
	id,
	threadId,
	text,
	agent,
	at,
}: Comment): TaskTodoCommentView {
	return { id, threadId, text, agent, at: at.toISOString() };
}

type Mutation =
	| ({ action: "create" } & TaskTodoCreateInput)
	| ({ action: "assign"; id: string } & TaskTodoAssignInput)
	| ({ action: "discussion"; id: string } & TaskTodoCommentInput)
	| ({ action: "start"; id: string } & TaskTodoStartInput)
	| ({ action: "stop"; id: string } & TaskTodoStopInput);

function mutation(
	body: Record<string, unknown>,
	id?: string,
	action?: string,
): Mutation {
	if (!id) {
		only(body, "title", "assignee", "dependsOn");
		const dependsOn = optionalList(body, "dependsOn")?.map(taskUuid);
		return {
			action: "create",
			title: requiredText(body, "title"),
			assignee: requiredText(body, "assignee"),
			...(dependsOn && { dependsOn }),
		};
	}
	switch (action) {
		case "assign":
			only(body, "version", "assignee");
			return {
				action,
				id,
				version: revision(body.version),
				assignee: requiredText(body, "assignee"),
			};
		case "discussion":
			only(body, "assignmentVersion", "text");
			return {
				action,
				id,
				assignmentVersion: revision(body.assignmentVersion),
				text: requiredText(body, "text"),
			};
		case "start":
			only(body, "version", "requestId");
			return {
				action,
				id,
				version: revision(body.version),
				requestId: taskUuid(body.requestId),
			};
		case "stop":
			only(body, "requestId");
			return { action, id, requestId: taskUuid(body.requestId) };
		default:
			throw missing();
	}
}

async function write(
	board: Board,
	conversationId: string | null,
	op: Mutation,
) {
	switch (op.action) {
		case "create": {
			if (!conversationId || !board.createTodo) throw missing();
			const { title, assignee, dependsOn } = op;
			return item(
				await board.createTodo({
					conversationId,
					title,
					assignee,
					...(dependsOn && { dependsOn }),
				}),
			);
		}
		case "assign":
			if (!board.assignTodo) throw missing();
			return item(
				await board.assignTodo({ id: op.id, version: op.version }, op.assignee),
			);
		case "discussion":
			if (!board.commentTodo) throw missing();
			return comment(
				await board.commentTodo(
					{ id: op.id, assignmentVersion: op.assignmentVersion },
					op.text,
				),
			);
		case "start": {
			if (!board.startTodo) throw missing();
			const status = await board.startTodo(
				{ id: op.id, version: op.version },
				op.requestId,
			);
			return { status } satisfies TaskTodoTurnView;
		}
		case "stop": {
			if (!board.stopTodo) throw missing();
			const stopped = await board.stopTodo(op.id, op.requestId);
			return { stopped } satisfies TaskStopView;
		}
	}
}

/** One URL names one board. Never reconstruct a missing grant from campaign
 * history, a position in a page, the latest outing, or an unscoped item read. */
export class TodoRoutes {
	readonly #cursors = new TaskCursors();

	async handle(
		request: Request,
		admission: Authenticated,
		access: PageAccess,
		origin: string,
		taskId: string,
		target: { conversationId: string | null } | { completed: true },
		parts: readonly string[],
	) {
		const completed = "completed" in target;
		if (completed && (request.method !== "GET" || !supportsTodos(access.book)))
			throw missing();
		const from = request.headers.get("origin");
		if ((request.method !== "GET" || from !== null) && from !== origin)
			throw new HttpError(403, "Foreign origin.");
		if (
			parts.length > 2 ||
			(request.method !== "GET" && request.method !== "POST")
		)
			throw missing();
		const id = parts[0] === undefined ? undefined : taskUuid(parts[0]);
		const action = parts[1];
		const params = new URL(request.url).searchParams;
		const drafts = access.handoffs();
		const veto = () => access.veto() || request.signal.aborted;
		const recheck = async () => {
			await access.recheck(() => drafts.requireTask(taskId));
			if (veto()) throw missing();
		};
		const { session, actor, visitor } = admission;
		const guard: Parameters<
			NonNullable<TaskLedgerView["ownerCompletedTodos"]>
		>[0] = {
			taskId,
			recheck,
			veto,
			async checkSession(tx) {
				// The login may have ended on another host while the ledger was
				// waiting for its task lock. Serialize that logout with this operation.
				if (!session) return true;
				if (!actor) return false;
				const [live] =
					await tx`SELECT 1 FROM web_sessions WHERE id_hash=${Buffer.from(session, "hex")}
					AND principal_id=${visitor.principal.id} AND expires_at>clock_timestamp()
					AND actor->>'provider'=${actor.provider} AND actor->>'subject'=${actor.subject} FOR SHARE`;
				return !!live;
			},
		};
		const results = completed
			? access.book.ownerCompletedTodos?.(guard)
			: undefined;
		const board = !completed
			? access.book.ownerTodos?.({
					...guard,
					conversationId: target.conversationId,
				})
			: undefined;
		if (!board && !results) throw missing();
		const conversationId = completed ? null : target.conversationId;
		const deliver = async <T>(run: () => Promise<T>, expires = Infinity) => {
			await recheck();
			if (veto() || expires <= Date.now()) throw missing();
			let result: T;
			try {
				result = await run();
			} catch (error) {
				// The console otherwise relays some plugin and agent errors verbatim.
				if (!(error instanceof TaskLedgerError)) throw missing();
				await recheck();
				throw error;
			}
			await recheck();
			if (veto() || expires <= Date.now()) throw missing();
			return json(result);
		};
		if (request.method === "POST") {
			if (!board) throw missing();
			if (params.size) throw invalid();
			const op = mutation(await bodyOf(request), id, action);
			return deliver(() => write(board, conversationId, op));
		}
		if (id && !action) {
			if (params.size) throw invalid();
			return deliver(async () => {
				if (results) {
					const row = await results.get(id);
					if (row.id !== id) throw missing();
					return completedItem(taskId, row);
				}
				const row = await board?.todo?.(id);
				if (!row || row.id !== id) throw missing();
				return item(row);
			});
		}
		if (action && action !== "discussion") throw missing();
		const { query, limit, cursor } = pageParameters(params, "history");
		const mode = params.get("history");
		if (
			(id && params.has("query")) ||
			(mode !== null &&
				(id || !conversationId || (mode !== "0" && mode !== "1")))
		)
			throw invalid();
		const history = mode === "1";
		const { after, expires, issue } = this.#cursors.open(
			admission,
			access.password,
			{ taskId, conversationId, completed, id, query, history },
			cursor,
		);
		const filter = { limit, ...(after && { cursor: after }) };
		const paging = (page: { more: true; cursor: string } | { more: false }) =>
			page.more
				? ({ more: true, cursor: issue(page.cursor) } as const)
				: ({ more: false } as const);
		return deliver(async () => {
			if (id) {
				const page = results
					? await results.discussion({ ...filter, id })
					: await board?.todoDiscussionPage?.({ ...filter, id });
				if (!page) throw missing();
				return {
					threadId: page.threadId,
					comments: page.comments.map(comment),
					...paging(page),
				} satisfies TaskTodoDiscussionView;
			}
			if (results) {
				const page = await results.list({ ...filter, query });
				return {
					todos: page.todos.map((row) => completedItem(taskId, row)),
					total: page.total,
					...paging(page),
				} satisfies TaskCompletedTodosView;
			}
			if (!board) throw missing();
			const page =
				conversationId === null
					? await board.listStandingTodosPage?.({ ...filter, taskId, query })
					: await board.listTodosPage?.({
							...filter,
							conversationId,
							query,
							history,
						});
			if (!page) throw missing();
			return {
				todos: page.todos.map(item),
				...(page.total !== undefined && { total: page.total }),
				...paging(page),
			} satisfies TaskTodosView;
		}, expires);
	}
}
