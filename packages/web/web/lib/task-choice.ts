import { useLayoutEffect, useRef } from "react";
import type { TaskSessionView, TaskSummaryView } from "../../src/api-types.ts";
import { currentAssignment } from "./task-board-model.ts";
import { matchesTarget, targetOf } from "./task-view.ts";
import type { TaskTarget } from "./task-workspace.ts";
import type { taskMemory } from "./work-return.ts";

type Board = ReturnType<typeof taskMemory>;

/** The conversation the person chose last, until its task is assigned anew or has a newer one. */
export function chosenTarget(
	board: Board | undefined,
	task: {
		id: string;
		assignmentVersion: number;
		newest: string | undefined;
	},
): TaskTarget | undefined {
	const choice = board?.choices.get(task.id);
	return choice &&
		choice.assignmentVersion === task.assignmentVersion &&
		(choice.newest === undefined || choice.newest === task.newest)
		? choice.target
		: undefined;
}

/**
 * The conversation an address opens: the one it names, else the chosen one, else the newest. One
 * opened by the task's own address stays while that is open, whatever starts beside it.
 */
export function usePresentSession(
	task: TaskSummaryView | undefined,
	routeKey: string | undefined,
	board: Board | undefined,
): TaskSessionView | undefined {
	const opened = useRef<{ routeKey: string | undefined; id: string }>(
		undefined,
	);
	const newest = task?.sessions.at(-1)?.conversationId;
	const own = task?.sessions.filter((one) => currentAssignment(task, one));
	const find = (id: string | undefined) =>
		id === undefined
			? undefined
			: own?.find((one) => one.conversationId === id);
	const chosen = task && chosenTarget(board, { ...task, newest });
	const session =
		routeKey === undefined || routeKey.startsWith("task:")
			? ((opened.current?.routeKey === routeKey
					? find(opened.current?.id)
					: undefined) ??
				own?.find((one) => chosen && matchesTarget(one, chosen)) ??
				own?.at(-1))
			: task?.sessions.find((one) => one.conversationId === routeKey);
	const id = session?.conversationId;
	useLayoutEffect(() => {
		opened.current = id === undefined ? undefined : { routeKey, id };
	}, [routeKey, id]);
	return session;
}

/** Remembers what is open as the choice for its task. */
export function useChoice(
	board: Board | undefined,
	task: TaskSummaryView | undefined,
	session: TaskSessionView | undefined,
) {
	const latest = useRef({ task, session });
	latest.current = { task, session };
	const id = session?.conversationId;
	useLayoutEffect(() => {
		const { task, session } = latest.current;
		if (!board || !task || !session || id === undefined) return;
		if (!currentAssignment(task, session)) return;
		board.choices.set(task.id, {
			assignmentVersion: task.assignmentVersion,
			target: targetOf(session),
			newest: task.sessions.at(-1)?.conversationId,
		});
	}, [board, id]);
}
