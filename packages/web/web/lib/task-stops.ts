import type {
	TaskSessionView,
	TaskStopInput,
	TaskStopView,
} from "../../src/api-types.ts";
import { chatPath, currentAssignment, sameLink } from "./task-board-model.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import { matchesTarget, targetKey } from "./task-view.ts";
import type { TaskTarget } from "./task-workspace.ts";

/** Bind before rendering. A successor in the same conversation is a different stop gesture. */
export function taskStops(
	{
		grant,
		task,
		session,
		cards,
		standingOverview,
	}: ReturnType<typeof useTaskBook>,
	pending: ReadonlyMap<string, string>,
	live: string | undefined,
	once: (key: string, write: () => Promise<boolean>) => Promise<boolean>,
) {
	function binding(link: TaskSessionView) {
		if (!task || !currentAssignment(task, link)) return;
		const key = targetKey(link);
		const local =
			pending.get(key) ??
			(session && sameLink(link, session) ? live : undefined);
		const card = cards.find((c) => sameLink(link, c));
		const requestId =
			local ??
			(task.status === "open" && !card?.readOnly ? card?.requestId : undefined);
		if (!requestId) return;
		return {
			key: JSON.stringify([key, requestId]),
			lock: `stop:${key}`,
			running:
				!!local ||
				card?.status === "running" ||
				card?.status === "using-tool" ||
				card?.status === "writing",
			stop: () =>
				void once(`stop:${key}`, async () => {
					const input: TaskStopInput = {
						assignmentVersion: link.assignmentVersion,
						requestId,
					};
					const result = await grant.access<TaskStopView>(
						`${chatPath(link)}/stop`,
						undefined,
						input,
					);
					return result.stopped;
				}),
		};
	}
	const selected = session && binding(session);
	return {
		stopKey: selected?.key,
		stop(target: TaskTarget) {
			if (
				!task ||
				!session ||
				!matchesTarget(session, target) ||
				!currentAssignment(task, session)
			)
				return;
			if (selected) selected.stop();
			else void once(`stop:${targetKey(target)}`, async () => false);
		},
		// Only an exact status request or local submission identifies a run. Never guess
		// which of several new sessions belongs to a pending standing start.
		activeStops:
			standingOverview && task?.status === "open"
				? task.sessions.flatMap((link, index) => {
						const current = binding(link);
						return current?.running ? [{ ...current, number: index + 1 }] : [];
					})
				: [],
	};
}
