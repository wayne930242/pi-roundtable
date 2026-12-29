import type { TaskCheckView, TaskSummaryView } from "../../src/api-types.ts";
import { plural, translate as t } from "./messages.ts";
import { coordinatorName } from "./task-check.ts";
import { askOf, askWords, strongest } from "./task-words.ts";
import type {
	TaskConversation,
	TaskHistory,
	TaskSelection,
	TaskTarget,
	TaskWorkspaceProps,
	WorkspaceTask,
} from "./task-workspace.ts";

/** Use the saved-work start even after a stopped opening. Standing work
 * keeps that path across assignment changes; the overview checks the grant. */
export function requiresWorkStart(
	task: Pick<WorkspaceTask, "work" | "standing" | "assignmentVersion">,
) {
	return (
		task.work !== undefined &&
		(task.standing ||
			!task.work.initial ||
			task.work.initial.assignmentVersion === task.assignmentVersion)
	);
}

/** A selected link must be readable and unclosed before offering a generic start. */
export function allowsNewConversation(
	selected?: TaskTarget,
	history?: TaskHistory,
) {
	return (
		!selected ||
		!!(
			history &&
			matchesTarget(selected, history) &&
			"messages" in history &&
			!history.requiresReassignment &&
			!history.campaignClosed
		)
	);
}

export const canStart = (
	task: Pick<WorkspaceTask, "title" | "description" | "handoff">,
) => !!(task.title.trim() || task.description?.trim() || task.handoff?.trim());

export const targetOf = ({
	taskId,
	assignmentVersion,
	conversationId,
}: TaskTarget): TaskTarget => ({ taskId, assignmentVersion, conversationId });
export function keyForTask(selection: NonNullable<TaskSelection>): string {
	return "conversationId" in selection
		? selection.conversationId
		: `task:${selection.taskId}`;
}

/** Only the index is null. A missing link must never open a different session. */
export function selectTask(
	tasks: readonly Pick<TaskSummaryView, "id" | "sessions">[],
	key: string | undefined,
): TaskSelection | undefined {
	if (key === undefined) return null;
	if (key.startsWith("task:")) {
		const taskId = key.slice(5);
		return tasks.some((task) => task.id === taskId) ? { taskId } : undefined;
	}
	for (const task of tasks) {
		const session = task.sessions.find((s) => s.conversationId === key);
		if (session)
			return session.taskId === task.id ? targetOf(session) : undefined;
	}
	return undefined;
}

export const targetKey = (target: TaskTarget) =>
	JSON.stringify(targetOf(target));
export const matchesTarget = (left: TaskTarget, right: TaskTarget) =>
	left.taskId === right.taskId &&
	left.assignmentVersion === right.assignmentVersion &&
	left.conversationId === right.conversationId;

export type TaskState =
	| TaskConversation["state"]
	| "unassigned"
	| "ready"
	| "completed"
	| "archived";

export function stateLabel(state: TaskState): string {
	switch (state) {
		case "waiting":
			return askWords("answer");
		case "failed":
			return askWords("failed");
		case "working":
			return t("In progress");
		case "paused":
			return t("Paused");
		case "ready":
			return t("Not started");
		case "unassigned":
			return t("Unassigned");
		case "completed":
			return t("Completed");
		case "archived":
			return t("Archived");
	}
}

/** The steady shell's word for a state: a task nobody works on now is idle, whoever ended its last turn. */
export const steadyLabel = (state: TaskState): string =>
	state === "paused" ? t("Idle") : stateLabel(state);

/**
 * How a task stands, in the one word that its row, the head of its page, its card in the coordinator's
 * conversation and the chip of a note all say: what it wants of the person, else what it is at.
 */
export function taskWords(task: {
	state: TaskState;
	/** A card to approve waits in it. */
	approval?: boolean | undefined;
	standingDecision?: boolean | undefined;
	standingPending?: boolean | undefined;
	check?: Pick<TaskCheckView, "state" | "fresh"> | undefined;
	/** When a standing task goes out next, for a place that says so. */
	next?: string | undefined;
}): string {
	const { state } = task;
	const over = state === "completed" || state === "archived";
	const ask = over
		? undefined
		: askOf({ ...task, decision: task.standingDecision });
	if (ask) return askWords(ask);
	if (over || state === "working") return steadyLabel(state);
	if (task.check?.fresh)
		return t("{name} is looking at it", { name: coordinatorName() });
	if (task.next) return task.next;
	return task.standingPending
		? t("Standing request pending")
		: steadyLabel(state);
}

export const groupLabel = (group: TaskView["group"]) =>
	({
		active: t("In progress"),
		deferred: t("Set aside"),
		past: t("Past tasks"),
	})[group];
export const conversationCount = (count: number) =>
	plural(count, "{count} conversation", "{count} conversations");

export interface TaskView {
	task: WorkspaceTask;
	title: string;
	group: "active" | "deferred" | "past";
	state: TaskState;
	current: TaskConversation[];
	previous: TaskConversation[];
	invoked: boolean;
}

/** Only this assignment contributes to status, previews, counts, search and default selection. */
export function taskView(
	task: WorkspaceTask,
	viewer: TaskWorkspaceProps["viewer"],
): TaskView {
	const current: TaskConversation[] = [];
	const previous: TaskConversation[] = [];
	for (const chat of task.conversations) {
		if (chat.taskId !== task.id) continue;
		if (chat.assignmentVersion === task.assignmentVersion && task.assignee)
			current.push(chat);
		else if (
			viewer === "manager" &&
			chat.assignmentVersion < task.assignmentVersion
		)
			previous.push(chat);
	}
	const invoked = current.some((c) => c.invoked ?? true);
	const busiest = strongest(current.map((c) => c.state));
	const state: TaskState =
		task.status !== "open"
			? task.status
			: busiest !== "paused"
				? busiest
				: invoked
					? "paused"
					: task.assignee
						? "ready"
						: "unassigned";
	return {
		task,
		current,
		previous,
		invoked,
		state,
		title: task.title.trim() || t("Untitled task"),
		group:
			task.status !== "open"
				? "past"
				: busiest !== "paused"
					? "active"
					: "deferred",
	};
}

export function includesQuery(
	{ task, title, current }: TaskView,
	query: string,
): boolean {
	return [
		title,
		task.description,
		task.progress,
		task.handoff,
		task.assignee?.name,
		...current.flatMap((c) => [c.title, c.preview, c.fileName]),
	].some((value) => value?.toLowerCase().includes(query));
}
