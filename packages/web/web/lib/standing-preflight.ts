import type {
	TaskSessionView,
	TaskSummaryView,
	TasksView,
} from "../../src/api-types.ts";
import { sameLink } from "./task-board-model.ts";
import type { TaskGrant } from "./task-grant.ts";
import type { TaskTarget } from "./task-workspace.ts";

interface Preflight {
	task: TaskSummaryView;
	link?: TaskSessionView;
	controller: AbortController;
}

// Each mounted board issues at most one standing write at a time. A refresh
// can contradict its inputs before React commits the new view. Track only the
// unsent request for this grant, never a decision or an ambiguous POST.
const pending = new WeakMap<TaskGrant, Preflight>();

export function watchRequest(grant: TaskGrant, check: Preflight) {
	pending.set(grant, check);
	return () => {
		if (pending.get(grant) === check) pending.delete(grant);
	};
}

export function invalidateRequest(
	grant: TaskGrant,
	link?: TaskTarget & { agent: string },
) {
	const check = pending.get(grant);
	if (check && (!link || (check.link && sameLink(check.link, link))))
		check.controller.abort();
}

export function sameOpenTask(task: TaskSummaryView, next: TaskSummaryView) {
	return (
		next.id === task.id &&
		!next.standing &&
		next.status === "open" &&
		next.version === task.version &&
		next.assignmentVersion === task.assignmentVersion &&
		next.assignee === task.assignee
	);
}

// Capabilities apply to the whole board, even when this page omits the task.
export function observeListing(grant: TaskGrant, listing: TasksView) {
	const check = pending.get(grant);
	if (!check) return;
	if (!listing.standing || (check.link && !listing.campaigns)) {
		check.controller.abort();
		return;
	}
	for (const task of listing.tasks) observeTask(grant, task);
}

export function observeTask(grant: TaskGrant, next: TaskSummaryView) {
	const check = pending.get(grant);
	if (!check || check.task.id !== next.id || next.version < check.task.version)
		return;
	const { task, link } = check;
	if (
		!sameOpenTask(task, next) ||
		(link && !next.sessions.some((session) => sameLink(link, session)))
	)
		check.controller.abort();
}
