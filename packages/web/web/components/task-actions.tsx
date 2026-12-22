import { useLayoutEffect, useRef, useState } from "react";
import type {
	TaskRuleView,
	TaskSummaryView,
	TaskUpdateInput,
} from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { hrefFor } from "../lib/router.ts";
import { type FormWords, useTaskForm } from "../lib/task-forms.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { Dialog } from "./dialog.tsx";
import { TextArea, TextField } from "./fields.tsx";
import { NoteFromTask } from "./task-notes.tsx";
import { holdOpen, TaskRuleSheet } from "./task-rule-sheet.tsx";

interface TaskActionsProps {
	mode: "menu" | "assign" | "edit" | "progress";
	promoted?: "complete" | "reopen" | "assign";
	suspended?: boolean;
	/** A change of this task is on its way, perhaps from a form that was left since. */
	saving?: boolean;
	task: TaskSummaryView;
	mainLabel: string;
	rules: TaskRuleView[];
	change(input: TaskUpdateInput): Promise<boolean>;
	onClose(): void;
}

/**
 * The form keeps the revision the owner saw, and its words outlast it until they are saved or it is
 * dismissed. A new assignment must never inherit an open form.
 */
export function TaskActions({
	mode,
	promoted,
	suspended,
	saving,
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
	const [first] = useState(task);
	const { held, keep, drop, saved } = useTaskForm(
		task.id,
		view === "menu" ? undefined : view,
	);
	const { title, description, progress } = { ...first, ...held };
	const [seen, setSeen] = useState(task.version);
	const version = held?.version ?? seen;
	const [sending, setSending] = useState(false);
	const busy = sending || !!saving;
	const [failed, setFailed] = useState(false);
	const stale = version !== task.version;
	const problem = stale
		? t("This task changed. Check it before trying again.")
		: failed
			? t(
					"Check the task list before trying again. Your changes may already be saved.",
				)
			: undefined;
	const edit = (words: Partial<FormWords>) =>
		keep({ ...held, ...words, version });
	const dismiss = () => {
		drop();
		onClose();
	};
	// The answer to a form that was left can come once it is open again, and its words are saved.
	const written = useRef(false);
	useLayoutEffect(() => {
		if (written.current && !held) onClose();
		written.current = !!held;
	}, [held, onClose]);
	async function submit(update: TaskUpdateInput["change"]) {
		if (busy) return false;
		if (stale && !failed) {
			setSeen(task.version);
			if (held) keep({ ...held, version: task.version });
			setFailed(true);
			return false;
		}
		setSending(true);
		const accepted = await change({ change: update, version: task.version });
		setSending(false);
		if (accepted) {
			saved(held);
			onClose();
		} else setFailed(true);
		return accepted;
	}
	if (view === "assign")
		return (
			<TaskRuleSheet
				mode="assign"
				suspended={suspended}
				mainLabel={mainLabel}
				rules={rules}
				busy={saving}
				draft={held && { text: held.handoff ?? "", agent: held.agent }}
				onEdit={({ text, agent }) => edit({ handoff: text, agent })}
				onCancel={dismiss}
				requireChoice={!!task.assignee}
				warning={problem}
				onSubmit={({ agent, handoff }) =>
					submit({ kind: "assign", agent, ...(handoff && { handoff }) })
				}
			/>
		);
	if (suspended) return null;
	const editing = view === "edit";
	const menu = view === "menu";
	return (
		<Dialog
			open
			title={
				menu
					? t("Task actions")
					: editing
						? t("Edit task")
						: t("Update progress")
			}
			holdsWords={!menu}
			onClose={() => {
				if (!busy) dismiss();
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
						editing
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
							{editing ? (
								<>
									<label>
										{t("Task title")}
										<TextField
											value={title}
											onChange={(event) =>
												edit({ title: event.currentTarget.value })
											}
										/>
									</label>
									<label>
										{t("Description")}
										<TextArea
											rows={4}
											value={description}
											onChange={(event) =>
												edit({ description: event.currentTarget.value })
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
										onChange={(event) =>
											edit({ progress: event.currentTarget.value })
										}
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
