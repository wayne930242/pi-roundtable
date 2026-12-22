import { useContext } from "react";
import type { TaskSummaryView } from "../../src/api-types.ts";
import { translate as t } from "../lib/messages.ts";
import { UnderHead } from "../lib/page-tab.ts";
import type { TaskAction, TaskAgent } from "../lib/task-workspace.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { Icon } from "./icons.tsx";
import { TaskPortrait } from "./task-index.tsx";

interface HeadProps {
	task: TaskSummaryView;
	action(action: TaskAction): void;
}

export function CampaignMenu({ task, action }: HeadProps) {
	return (
		<button
			type="button"
			className="icon-button task-menu"
			aria-label={t("Task actions")}
			onClick={(event) =>
				action({ kind: "menu", taskId: task.id, anchor: event.currentTarget })
			}
		>
			<Icon name="more" />
		</button>
	);
}

/** The way back and the menu over a list of a task. */
export function ListToolbar({ task, action }: HeadProps) {
	const under = useContext(UnderHead);
	const phone = useHandoff()?.phone;
	if (under) return null;
	return (
		<div className="task-toolbar">
			{phone && (
				<button
					className="task-return"
					type="button"
					onClick={() => action({ kind: "back" })}
				>
					<Icon name="back" />
					{t("Task board")}
				</button>
			)}
			<CampaignMenu action={action} task={task} />
		</div>
	);
}

/** Whose list it is. */
export function ListHeading({
	task,
	knight,
	note,
}: {
	task: TaskSummaryView;
	knight: TaskAgent;
	note?: string;
}) {
	const under = useContext(UnderHead);
	const phone = useHandoff()?.phone;
	if (under) return null;
	return (
		<div className="task-heading">
			<TaskPortrait agent={knight} size={phone ? 44 : 64} />
			<div>
				<h2>{task.title || t("Untitled task")}</h2>
				<span>
					{knight.name}
					{note}
				</span>
			</div>
		</div>
	);
}
