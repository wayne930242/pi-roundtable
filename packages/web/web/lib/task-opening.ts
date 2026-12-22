import { useLayoutEffect } from "react";
import type { TaskSessionView, TaskSummaryView } from "../../src/api-types.ts";
import { currentAssignment } from "./task-board-model.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import type { TaskTarget } from "./task-workspace.ts";

export interface Opening {
	grant: ReturnType<typeof useTaskBook>["grant"];
	requestId: string;
	source: TaskSummaryView;
	select: (link: TaskTarget) => void;
}

/** A scheduled outing can already be selected when the first manual turn starts. */
export function useOpeningTarget(
	opening: Opening | undefined,
	grant: Opening["grant"],
	task: TaskSummaryView | undefined,
	session: TaskSessionView | undefined,
) {
	const initial = task?.work?.initial;
	const target =
		opening?.grant === grant && initial?.version === opening.source.version
			? task?.sessions.find(
					(s) =>
						s.conversationId === initial.conversationId &&
						currentAssignment(opening.source, s),
				)
			: undefined;
	useLayoutEffect(() => {
		if (opening && target && session?.conversationId !== target.conversationId)
			opening.select(target);
	}, [opening, target, session]);
	return target &&
		session?.conversationId === target.conversationId &&
		opening &&
		currentAssignment(opening.source, session)
		? opening.requestId
		: undefined;
}
