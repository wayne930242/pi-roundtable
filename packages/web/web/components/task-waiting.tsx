import { useMemo } from "react";
import { useSelector } from "../lib/app-store.ts";
import { useWaiting } from "../lib/approvals.ts";
import { plural } from "../lib/messages.ts";
import type { TaskTarget } from "../lib/task-workspace.ts";
import { openWaiting, useTaskSource } from "../lib/waiting.ts";
import { installWaitingStyle } from "../lib/waiting-style.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { Icon } from "./icons.tsx";

export function TaskWaiting({ target }: { target: TaskTarget }) {
	const viewer = useSelector((state) => state.principal?.id);
	const owner = useWorkVisit()?.memory.owner ?? viewer;
	return owner && viewer === owner ? (
		<TaskButton owner={owner} target={target} />
	) : null;
}

function TaskButton({ owner, target }: { owner: string; target: TaskTarget }) {
	const { taskId, conversationId, assignmentVersion } = target;
	const scope = useMemo(
		() => ({ owner, taskId, conversationId, assignmentVersion }),
		[owner, taskId, conversationId, assignmentVersion],
	);
	useTaskSource(scope, useHandoff()?.cards);
	const rows = useWaiting(scope);
	if (!rows.length) return null;
	installWaitingStyle();
	return (
		<button
			type="button"
			className="task-waiting"
			onClick={() => openWaiting(rows, scope)}
		>
			<Icon name="shield" size={16} />
			{plural(
				rows.length,
				"{count} card waiting for an answer",
				"{count} cards waiting for an answer",
			)}
		</button>
	);
}
