import { useLayoutEffect, useState } from "react";
import { Loading } from "../components/states.tsx";
import { TaskActions } from "../components/task-actions.tsx";
import { TaskRuleSheet } from "../components/task-rule-sheet.tsx";
import { useSelector } from "../lib/app-store.ts";
import { useConfig } from "../lib/config.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { translate as t } from "../lib/messages.ts";
import { listedCoordinator } from "../lib/primary-chat.ts";
import { navigate } from "../lib/router.ts";
import { workspaceTasks } from "../lib/task-board-model.ts";
import { useTaskBook } from "../lib/task-board-reads.ts";
import { useTaskWrites } from "../lib/task-board-writes.ts";
import { keyForTask } from "../lib/task-view.ts";
import type { TaskAction } from "../lib/task-workspace.ts";
import { taskMemory, useWorkVisit } from "../lib/work-return.ts";
import css from "../styles/task-board.css" with { type: "text" };
import { TaskWorkspace } from "./task-workspace.tsx";

interface BoardProps {
	routeKey: string | undefined;
}

/** Nothing in the workspace, including pending drafts and dialogs, outlives the socket owner. */
export default function TaskBoardPage({ routeKey }: BoardProps) {
	const { owner, connects } = useSelector((state) => ({
		owner: state.principal?.id,
		connects: state.connects,
	}));
	return owner ? (
		<OwnerBoard key={connects} owner={owner} routeKey={routeKey} />
	) : (
		<Loading />
	);
}

type Sheet =
	| { mode: "create" }
	| { mode: "menu" | "assign"; id: string; assignment: number };

function OwnerBoard({ owner, routeKey }: BoardProps & { owner: string }) {
	installStyle("task-board", css);
	const config = useConfig();
	const mainLabel = useSelector((state) => {
		const key = listedCoordinator(state);
		const view = key ? state.rooms[key]?.view : undefined;
		return view?.displayName || view?.name || t("Back");
	});
	const visit = useWorkVisit();
	const memory = visit?.memory;
	const data = useTaskBook(owner, visit?.routeKey ?? routeKey);
	const { book, task, history, selection, session, denied } = data;
	useLayoutEffect(() => {
		if (!memory) return;
		if (denied) {
			memory.board = taskMemory();
			memory.last = { pane: "" };
		} else if (task) {
			memory.last = {
				pane: "tasks",
				taskId: task.id,
				...(session && {
					session: {
						taskId: session.taskId,
						conversationId: session.conversationId,
						assignmentVersion: session.assignmentVersion,
						agent: session.agent,
					},
				}),
			};
		} else memory.last = { pane: "tasks" };
	}, [memory, denied, task, session]);
	const [sheet, setSheet] = useState<Sheet>();
	const writes = useTaskWrites(data, routeKey, sheet);
	// A delayed save or a sheet's closing animation can finish after another form opened.
	const close = () => setSheet((held) => (held === sheet ? undefined : held));
	if (
		sheet &&
		sheet.mode !== "create" &&
		(sheet.id !== task?.id || sheet.assignment !== task.assignmentVersion)
	)
		close();
	function action(input: TaskAction) {
		switch (input.kind) {
			case "main":
				return navigate("");
			case "back":
				return navigate("tasks");
			case "blank":
				return setSheet({ mode: "create" });
			case "switch":
			case "open":
				return navigate("tasks", keyForTask(input.selection));
			case "stop":
				return writes.stop(input.target);
			case "assign":
			case "menu":
				if (task && task.id === input.taskId)
					setSheet({
						mode: input.kind,
						id: task.id,
						assignment: task.assignmentVersion,
					});
				return;
			case "new":
			case "start":
				if (
					task?.id === input.taskId &&
					task.assignmentVersion === input.assignmentVersion
				) {
					if (input.kind === "new") void writes.prepare();
					else void writes.start(input.target);
				}
		}
	}
	if (data.denied)
		return (
			<div className="page">
				<p role="alert">{t("Task unavailable.")}</p>
				<button type="button" onClick={() => navigate("")}>
					{t("Back")}
				</button>
			</div>
		);
	const error = data.failed ? t("Could not load tasks.") : writes.error;
	return (
		<>
			{!data.grant.connected ? (
				<p role="status">{t("Reconnecting…")}</p>
			) : (
				error && (
					<div role="alert" className="task-warning">
						{error}
						<button
							type="button"
							className="link-button"
							onClick={() => {
								writes.clearError();
								data.refresh();
							}}
						>
							{t("Refresh tasks")}
						</button>
					</div>
				)
			)}
			{!book ? (
				data.failed ? (
					<button type="button" onClick={() => navigate("")}>
						{mainLabel}
					</button>
				) : (
					<Loading />
				)
			) : (
				<>
					<TaskWorkspace
						mainLabel={mainLabel}
						viewer="manager"
						tasks={workspaceTasks(
							book,
							data.cards,
							data.detail,
							config.timeZone,
							writes.busy,
							history,
						)}
						selection={selection}
						history={history}
						busy={writes.busy}
						search={data.search}
						onSearch={data.setQuery}
						onAction={action}
						onSend={writes.onSend}
						onFirst={writes.onFirst}
						onRetry={data.refresh}
					/>
					{sheet &&
						(sheet.mode === "create" ? (
							<TaskRuleSheet
								mainLabel={mainLabel}
								rules={book.rules}
								mode="create"
								onCancel={close}
								onSubmit={async ({ title, agent }) => {
									const ok = await writes.create({ title, assignee: agent });
									if (ok) close();
									return ok;
								}}
							/>
						) : (
							task && (
								<TaskActions
									key={task.id}
									task={task}
									mainLabel={mainLabel}
									mode={sheet.mode}
									rules={book.rules}
									change={writes.change}
									onClose={close}
								/>
							)
						))}
				</>
			)}
		</>
	);
}
