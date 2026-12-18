import { useState } from "react";
import type {
	TaskSummaryView,
	TaskTodoCreateInput,
	TaskTodosView,
	TaskTodoView,
} from "../../src/api-types.ts";
import { type TodoBoard, todoKey } from "../lib/campaign-link.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { navigate } from "../lib/router.ts";
import { hasStandingBoard, todoPath, validTodo } from "../lib/todo-board.ts";
import { type TodoProps, useTodos } from "../lib/todo-reads.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { usePages } from "../lib/work-pages.ts";
import css from "../styles/campaign-todos.css" with { type: "text" };
import { useKnight } from "./campaign-history.tsx";
import { Icon } from "./icons.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { TodoSheet } from "./todo-sheet.tsx";

function commentCount(row: TaskTodoView) {
	if (!row.threadId) return t("No comments yet");
	return row.commentCount === undefined
		? t("Discussion")
		: plural(row.commentCount, "{count} comment", "{count} comments");
}
export function TodoProgress({ progress }: Pick<TaskTodoView, "progress">) {
	const { status } = progress;
	return (
		<span className="todo-progress" data-state={status}>
			<strong>
				{status === "pending"
					? t("Pending")
					: status === "waiting"
						? t("Waiting for a reply")
						: status === "blocked"
							? t("Blocked")
							: t("In progress")}
			</strong>
			{status !== "pending" &&
				` · ${status === "waiting" ? `${progress.who} · ${progress.what}` : progress.text}`}
		</span>
	);
}
function Row({ item, board }: { item: TaskTodoView; board: TodoBoard }) {
	const knight = useKnight(item.assignee);
	const phone = useHandoff()?.phone;
	return (
		<button
			type="button"
			className="todo-row"
			aria-label={item.title}
			onClick={() => navigate("tasks", todoKey({ ...board, id: item.id }))}
		>
			<span className="task-state" data-state={item.progress.status}>
				<span className="task-mark" />
			</span>
			<span className="todo-title task-clip">{item.title}</span>
			<span className="todo-meta">
				<TodoProgress progress={item.progress} />
				<span className="todo-who">
					{!phone && <TaskPortrait agent={knight} size={20} />}
					{knight.name}
				</span>
				<span className="todo-count">{commentCount(item)}</span>
			</span>
			<Icon name="chevron" size={16} />
		</button>
	);
}

export function StandingBoard({
	task,
	...props
}: TodoProps & { task: TaskSummaryView }) {
	return hasStandingBoard(task) ? (
		<OpenTodos
			key={task.id}
			{...props}
			board={{ kind: "standing", taskId: task.id }}
			writable={task.status === "open"}
		/>
	) : null;
}

export function OpenTodos({
	board,
	grant,
	cause,
	writable,
}: TodoProps & { board: TodoBoard; writable: boolean }) {
	installStyle("campaign-todos", css);
	const { memory, refresh, current } = useTodos(board.taskId, cause);
	const path = todoPath(board);
	const pinned = board.kind === "campaign";
	const phone = useHandoff()?.phone;
	const hint = pinned && (
		<small>{t("Only unfinished to-dos, not updates or notifications.")}</small>
	);
	const [folded, fold] = useState(() => memory.folded.has(path));
	const [create, show] = useState(false);
	const result = usePages<TaskTodosView>(
		grant,
		refresh,
		`${path}?limit=25`,
		"",
	);
	const rows = result.pages.flatMap((p) => p.todos ?? []);
	const invalid =
		!current() ||
		result.failed ||
		result.pages.some((p) => !Array.isArray(p.todos)) ||
		rows.some((row) => !validTodo(row) || row.result !== null) ||
		new Set(rows.map((row) => row.id)).size !== rows.length;
	const canCreate = pinned && writable && !invalid && !result.loading;
	const label = pinned
		? t("Open to-dos for this campaign")
		: t("To-do board · Unfinished");
	const count =
		result.pages[0]?.total ?? (!result.more ? rows.length : undefined);
	async function save(input: TaskTodoCreateInput) {
		if (!canCreate || !current() || memory.writes.has(path)) return false;
		memory.writes.add(path);
		try {
			const row = await grant.access<TaskTodoView>(path, undefined, input);
			if (
				!current() ||
				!validTodo(row) ||
				row.assignee !== input.assignee ||
				row.title !== input.title
			)
				return false;
			fold(false);
			memory.folded.delete(path);
			return true;
		} catch {
			return false;
		} finally {
			memory.writes.delete(path);
			memory.refresh();
		}
	}
	const panel = (
		<section
			className={`todo-board${pinned ? " todo-pinned" : ""}`}
			aria-label={label}
		>
			<header>
				<button
					type="button"
					className="todo-fold"
					aria-expanded={!folded}
					aria-label={label}
					onClick={() => {
						if (folded) memory.folded.delete(path);
						else memory.folded.add(path);
						fold(!folded);
					}}
				>
					<Icon name="list" size={18} />
					{label} {!invalid && !result.loading && count}
					<Icon name="chevron" size={16} />
				</button>
				{!phone && hint}
				{canCreate && (
					<button
						type="button"
						className="icon-button"
						aria-label={t("New to-do")}
						onClick={() => show(true)}
					>
						<Icon name="plus" size={18} />
					</button>
				)}
				<button
					type="button"
					className="icon-button"
					aria-label={t("Refresh to-dos")}
					onClick={() => memory.refresh()}
				>
					<Icon name="refresh" size={16} />
				</button>
			</header>
			{!folded && (
				<div className="todo-rows">
					{invalid ? (
						<p role="alert">{t("To-dos unavailable. Refresh to try again.")}</p>
					) : result.loading ? (
						<p role="status">{t("Loading…")}</p>
					) : (
						<>
							{rows.map((row) => (
								<Row key={row.id} item={row} board={board} />
							))}
							{!rows.length && (
								<p role="status">{t("No unfinished to-dos.")}</p>
							)}
							{result.more && (
								<button
									className="secondary"
									type="button"
									disabled={result.busy}
									onClick={() => void result.advance()}
								>
									{t("Load more")}
								</button>
							)}
						</>
					)}
				</div>
			)}
			{canCreate && create && (
				<TodoSheet
					kind="create"
					items={rows}
					create={save}
					close={() => show(false)}
					current={() => current() && grant.active()}
				/>
			)}
		</section>
	);
	return (
		<>
			{panel}
			{phone && hint}
		</>
	);
}
