import type {
	TaskCompletedTodosView,
	TaskCompletedTodoView,
	TaskSummaryView,
	TaskTodoView,
} from "../../src/api-types.ts";
import type { TodoBoard, TodoLink } from "./campaign-link.ts";
import { signal } from "./signal.ts";
import { taskPath } from "./task-board-model.ts";

export function hasStandingBoard(task: TaskSummaryView & { standing?: true }) {
	return task.standing === true;
}

export function todoPath(link: TodoBoard | TodoLink) {
	const root = taskPath(link.taskId);
	const path =
		link.kind === "campaign"
			? `${root}/campaigns/${encodeURIComponent(link.conversationId)}/todos`
			: link.kind === "standing"
				? `${root}/todos`
				: `${root}/completed-todos`;
	return "id" in link && link.id
		? `${path}/${encodeURIComponent(link.id)}`
		: path;
}

export function validTodo(row: TaskTodoView) {
	return (
		typeof row?.id === "string" &&
		/^[\w-]+$/.test(row.id) &&
		typeof row.title === "string" &&
		typeof row.assignee === "string" &&
		Number.isSafeInteger(row.version) &&
		row.version > 0 &&
		Number.isSafeInteger(row.assignmentVersion) &&
		row.assignmentVersion > 0 &&
		(row.threadId === null || typeof row.threadId === "string") &&
		Number.isFinite(Date.parse(row.createdAt)) &&
		Array.isArray(row.dependencies) &&
		["pending", "waiting", "working", "blocked"].includes(
			row.progress?.status,
		) &&
		(row.result === null
			? row.completedAt === null
			: typeof row.result === "string" &&
				Number.isFinite(Date.parse(row.completedAt)))
	);
}
export function validResult(row: TaskTodoView): row is TaskCompletedTodoView {
	if (!validTodo(row) || row.result === null) return false;
	const result: Partial<TaskCompletedTodoView> = row;
	const {
		completedBy,
		sourceConversationId,
		sourceNumber,
		completionConversationId,
		completionNumber,
	} = result;
	return (
		typeof completedBy === "string" &&
		!!completedBy &&
		typeof sourceConversationId === "string" &&
		/^[\w-]+$/.test(sourceConversationId) &&
		typeof sourceNumber === "number" &&
		Number.isSafeInteger(sourceNumber) &&
		sourceNumber > 0 &&
		(completionConversationId === null
			? completionNumber === null
			: typeof completionConversationId === "string" &&
				/^[\w-]+$/.test(completionConversationId) &&
				typeof completionNumber === "number" &&
				Number.isSafeInteger(completionNumber) &&
				completionNumber > 0)
	);
}

/** A one-row unfiltered page is enough for the tab. Never infer the
 * task-wide total from a partial page or a search result. */
export function completedCount(page: TaskCompletedTodosView | undefined) {
	if (!page || !Number.isSafeInteger(page.total) || page.total < 0) return;
	const more = page.total > 1;
	if (
		Array.isArray(page.todos) &&
		page.todos.length === Math.min(page.total, 1) &&
		page.todos.every(validResult) &&
		page.more === more
	)
		return page.total;
}

export interface TodoTurn {
	path: string;
	requestId: string;
	status: "pending" | "uncertain" | "stopping";
}
export interface ResultSearch {
	query: string;
	depth: Map<string, number>;
}

/** Owned by one task in one login's WorkMemory. Board aliases share only the
 * item's draft and stop receipt, never a read, grant or discussion cursor. */
export class TodoMemory {
	readonly changed = signal();
	readonly drafts = new Map<string, { assignment: number; text: string }>();
	readonly turns = new Map<string, TodoTurn>();
	readonly writes = new Set<string>();
	readonly folded = new Set<string>();
	readonly depth = new Map<string, number>();
	search: ResultSearch = { query: "", depth: new Map() };
	revision = 0;

	refresh() {
		this.revision++;
		this.changed.emit();
	}
	// Losing a read is not a terminal receipt for an outstanding start. Keep
	// its exact stop key in this login, never an editable draft or result query.
	forgetDraft(id: string) {
		if (this.drafts.delete(id)) this.changed.emit();
	}
	revokeCampaign() {
		this.drafts.clear();
		this.search = { query: "", depth: new Map() };
		this.depth.clear();
		this.folded.clear();
		this.changed.emit();
	}
}
