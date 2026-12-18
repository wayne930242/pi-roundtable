import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import type {
	TaskCompletedTodoView,
	TaskTodoDiscussionView,
	TaskTodoView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import type { TodoLink } from "./campaign-link.ts";
import { translate as t } from "./messages.ts";
import { type Listing, type TaskGrant, useRead } from "./task-board-reads.ts";
import { TodoMemory, todoPath, validResult, validTodo } from "./todo-board.ts";
import { usePages } from "./work-pages.ts";
import { useWorkVisit } from "./work-return.ts";

export interface TodoProps {
	grant: TaskGrant;
	cause: object;
}

export function useTodos(taskId: string, cause: object) {
	const board = useWorkVisit()?.memory.board;
	const memory = useMemo(() => {
		const held = board?.todos.get(taskId) ?? new TodoMemory();
		board?.todos.set(taskId, held);
		return held;
	}, [board, taskId]);
	const revision = memory.changed.use(() => memory.revision);
	const token = board?.revocations.get(`task:${taskId}`);
	const current = useCallback(
		() =>
			!board ||
			(board.todos.get(taskId) === memory &&
				!board.unavailable.has(`task:${taskId}`) &&
				board.revocations.get(`task:${taskId}`) === token),
		[board, memory, taskId, token],
	);
	const refresh = useMemo(
		() => ({ revision, cause, depth: memory.depth }),
		[revision, cause, memory],
	);
	return { memory, refresh, current };
}

interface Receipt {
	item: TaskTodoView | TaskCompletedTodoView;
	discussion: Listing<TaskTodoDiscussionView>;
	scope: object;
}

/** Never render the list row as an authorized detail. A single record and its
 * first discussion page must both survive the same grant and board checks. */
export function useTodoRecord(
	grant: TaskGrant,
	{ memory, refresh, current }: ReturnType<typeof useTodos>,
	link: TodoLink,
	access: "ready" | "checking" | "denied" = "ready",
) {
	const { id, kind } = link;
	const path = todoPath(link);
	const discussion = `${path}/discussion?limit=25`;
	const board = useWorkVisit()?.memory.board;
	const [held, set] = useState<Receipt>();
	const scope = useMemo(
		() => ({ grant, path, memory, access, revision: refresh.revision }),
		[grant, path, memory, access, refresh.revision],
	);
	const load = useCallback(
		async (signal: AbortSignal) => {
			const revocations = board?.revocations;
			const item =
				kind === "completed"
					? await grant.access<TaskCompletedTodoView>(path, signal)
					: await grant.access<TaskTodoView>(path, signal);
			if (
				!current() ||
				item.id !== id ||
				(kind === "completed" ? !validResult(item) : !validTodo(item))
			)
				throw new ApiFailure(t("Task unavailable."));
			const value = await grant.access<TaskTodoDiscussionView>(
				discussion,
				signal,
			);
			if (!current()) throw new ApiFailure(t("Task unavailable."));
			return { item, discussion: { value, revocations }, scope };
		},
		[board, kind, grant, path, id, discussion, current, scope],
	);
	const failed = useRead(
		grant,
		refresh,
		id && access === "ready" ? load : undefined,
		set,
	);
	const record =
		!failed && held?.scope === scope && current() ? held : undefined;
	const paging = useMemo(
		() => ({
			depth: new Map<string, number>(),
			assignment: record?.item.assignmentVersion,
		}),
		[record?.item.assignmentVersion],
	);
	const stream = usePages<TaskTodoDiscussionView>(
		grant,
		paging,
		record ? discussion : undefined,
		"",
		record?.discussion,
	);
	const pages = stream.pages;
	const thread = pages[0]?.threadId;
	const comments = pages.flatMap((p) => p.comments ?? []);
	const denied =
		access === "denied" ||
		failed ||
		!current() ||
		stream.failed ||
		(record?.item.threadId != null && record.item.threadId !== thread) ||
		pages.some(
			(p) =>
				!Array.isArray(p.comments) ||
				p.threadId !== thread ||
				(!thread && (p.more || p.comments.length)),
		) ||
		comments.some(
			(c) =>
				!c?.id ||
				!thread ||
				c.threadId !== thread ||
				!Number.isFinite(Date.parse(c.at)) ||
				typeof c.text !== "string",
		) ||
		new Set(comments.map((c) => c.id)).size !== comments.length;
	useLayoutEffect(() => {
		if (denied && id) memory.forgetDraft(id);
	}, [denied, id, memory]);
	return {
		memory,
		current,
		denied,
		item: denied ? undefined : record?.item,
		comments: comments.reverse(),
		stream,
	};
}
