import { useState } from "react";
import type {
	TaskRuleView,
	TaskSummaryView,
	TaskUpdateInput,
} from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { hrefFor } from "../lib/router.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { Dialog } from "./dialog.tsx";
import { TextArea, TextField } from "./fields.tsx";
import { NoteFromTask } from "./task-notes.tsx";
import { holdOpen, TaskRuleSheet } from "./task-rule-sheet.tsx";

interface TaskActionsProps {
	mode: "menu" | "assign" | "edit" | "progress";
	promoted?: "complete" | "reopen" | "assign";
	suspended?: boolean;
	task: TaskSummaryView;
	mainLabel: string;
	rules: TaskRuleView[];
	change(input: TaskUpdateInput): Promise<boolean>;
	onClose(): void;
}

/** The form keeps the revision the owner saw. A new assignment must never inherit an open form. */
export function TaskActions({
	mode,
	promoted,
	suspended,
	task,
	mainLabel,
	rules,
	change,
	onClose,
}: TaskActionsProps) {
	const config = useConfig();
	const work = useWorkVisit();
	const files =
		config.panes.includes("workspace") &&
		(!work || config.app?.legacyNavigation);
	const [view, setView] = useState<"menu" | "assign" | "edit" | "progress">(
		mode,
	);
	const [title, setTitle] = useState(task.title);
	const [description, setDescription] = useState(task.description);
	const [progress, setProgress] = useState(task.progress);
	const [version, setVersion] = useState(task.version);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const stale = version !== task.version;
	const problem = stale
		? t("This task changed. Check it before trying again.")
		: failed
			? t(
					"Check the task list before trying again. Your changes may already be saved.",
				)
			: undefined;
	async function submit(update: TaskUpdateInput["change"]) {
		if (busy) return false;
		if (stale && !failed) {
			setVersion(task.version);
			setFailed(true);
			return false;
		}
		setBusy(true);
		const accepted = await change({ change: update, version: task.version });
		setBusy(false);
		if (accepted) onClose();
		else setFailed(true);
		return accepted;
	}
	if (view === "assign")
		return (
			<TaskRuleSheet
				mode="assign"
				suspended={suspended}
				mainLabel={mainLabel}
				rules={rules}
				onCancel={onClose}
				requireChoice={!!task.assignee}
				warning={problem}
				onSubmit={({ agent, handoff }) =>
					submit({ kind: "assign", agent, ...(handoff && { handoff }) })
				}
			/>
		);
	if (suspended) return null;
	const edit = view === "edit";
	const menu = view === "menu";
	return (
		<Dialog
			open
			title={
				menu ? t("Task actions") : edit ? t("Edit task") : t("Update progress")
			}
			holdsWords={!menu}
			onClose={() => {
				if (!busy) onClose();
			}}
		>
			<form
				className="task-actions"
				ref={busy ? holdOpen : undefined}
				onSubmit={(event) => {
					event.preventDefault();
					if (
						menu ||
						event.currentTarget.closest("dialog")?.dataset.state === "closing"
					)
						return;
					void submit(
						edit
							? { kind: "edit", title, description }
							: { kind: "progress", text: progress },
					);
				}}
			>
				<strong>{task.title || t("Untitled task")}</strong>
				{problem && <p role="alert">{problem}</p>}
				{stale && (
					<p>
						{task.description} {task.progress}
					</p>
				)}
				<fieldset disabled={busy}>
					{menu ? (
						<>
							{files && (
								<a className="menu-link menu-item" href={hrefFor("workspace")}>
									{t("Files")}
								</a>
							)}
							{task.status === "open" ? (
								<>
									<button
										type="button"
										className="secondary"
										onClick={() => setView("edit")}
									>
										{t("Edit task")}
									</button>
									<button
										type="button"
										className="secondary"
										onClick={() => setView("progress")}
									>
										{t("Update progress")}
									</button>
									{(promoted !== "assign" || stale) &&
										(!task.work || task.work.initial) && (
											<button
												type="button"
												className="secondary"
												onClick={() => setView("assign")}
											>
												{t("Assign rule")}
											</button>
										)}
									{(promoted !== "complete" || stale) && (
										<button
											type="button"
											onClick={() => void submit({ kind: "complete" })}
										>
											{t("Complete")}
										</button>
									)}
								</>
							) : (
								(promoted !== "reopen" || stale) && (
									<button
										type="button"
										onClick={() => void submit({ kind: "reopen" })}
									>
										{t("Reopen")}
									</button>
								)
							)}
							<NoteFromTask task={task.id} done={onClose} />
							{task.status !== "archived" && (
								<button
									type="button"
									className="secondary"
									onClick={() => void submit({ kind: "archive" })}
								>
									{t("Archive")}
								</button>
							)}
						</>
					) : (
						<>
							{edit ? (
								<>
									<label>
										{t("Task title")}
										<TextField
											value={title}
											onChange={(event) => setTitle(event.currentTarget.value)}
										/>
									</label>
									<label>
										{t("Description")}
										<TextArea
											rows={4}
											value={description}
											onChange={(event) =>
												setDescription(event.currentTarget.value)
											}
										/>
									</label>
								</>
							) : (
								<label>
									{t("Progress")}
									<TextArea
										rows={4}
										value={progress}
										onChange={(event) => setProgress(event.currentTarget.value)}
									/>
								</label>
							)}
							<button type="submit">{busy ? t("Saving…") : t("Save")}</button>
						</>
					)}
				</fieldset>
			</form>
		</Dialog>
	);
}
