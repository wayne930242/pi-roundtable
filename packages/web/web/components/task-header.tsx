import type { ReactNode, Ref } from "react";
import { useSelector } from "../lib/app-store.ts";
import { translate as t } from "../lib/messages.ts";
import { listedCoordinatorName } from "../lib/primary-chat.ts";
import {
	allowsNewConversation,
	requiresWorkStart,
	type TaskView,
} from "../lib/task-view.ts";
import type {
	TaskConversation,
	TaskWorkspaceProps,
} from "../lib/task-workspace.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { Icon } from "./icons.tsx";
import { OriginalText } from "./work-branch.tsx";

interface Props
	extends Pick<TaskWorkspaceProps, "onAction" | "viewer" | "history" | "busy"> {
	phone: boolean;
	view?: TaskView;
	backRef: Ref<HTMLButtonElement>;
	branch?: ReactNode;
	original?: { raw: boolean; toggle(): void };
	selected?: TaskConversation;
	promoted?: "complete" | "reopen" | "assign";
}

export function NewConversation({
	view,
	selected,
	history,
	busy,
	onAction,
	viewer,
}: Props) {
	if (
		!view ||
		viewer !== "manager" ||
		view.task.status !== "open" ||
		view.task.fixedAssignee ||
		!allowsNewConversation(selected, history) ||
		requiresWorkStart(view.task) ||
		!view.current.length ||
		(selected && !view.current.includes(selected))
	)
		return null;
	return (
		<button
			disabled={busy?.has(`prepare:${view.task.id}`)}
			type="button"
			className="secondary task-new"
			onClick={() =>
				onAction({
					kind: "new",
					taskId: view.task.id,
					assignmentVersion: view.task.assignmentVersion,
				})
			}
		>
			<Icon name="plus" size={18} />
			{t("New conversation")}
		</button>
	);
}

export function TaskHeader(props: Props & { quick?: boolean }) {
	const { view, phone, backRef, onAction, branch, viewer, promoted, quick } =
		props;
	const visit = useWorkVisit();
	const name = useSelector(listedCoordinatorName);
	const home = view && visit?.fromHome === view.task.id ? name : undefined;
	return (
		<div className="task-toolbar">
			{phone && (
				<button
					type="button"
					className="task-return"
					ref={backRef}
					aria-label={
						home ? t("Back to {name}", { name: home }) : t("Back to task board")
					}
					onClick={() => onAction({ kind: home ? "main" : "back" })}
				>
					<Icon name="back" />
					<span className="task-clip">{home || t("Task board")}</span>
				</button>
			)}
			{viewer === "manager" && view && (
				<>
					{branch}
					{quick &&
						props.original &&
						props.history &&
						"messages" in props.history &&
						!!props.history.messages.length && (
							<OriginalText {...props.original} />
						)}
					{!quick && <NewConversation {...props} />}
					<button
						type="button"
						className="icon-button task-menu"
						aria-label={t("Task actions")}
						onClick={(event) =>
							onAction({
								kind: "menu",
								taskId: view.task.id,
								anchor: event.currentTarget,
								...(promoted && { promoted }),
							})
						}
					>
						<Icon name="more" />
					</button>
				</>
			)}
		</div>
	);
}
