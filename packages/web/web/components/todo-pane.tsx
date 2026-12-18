import { useLayoutEffect, useState } from "react";
import type { TaskTodoView } from "../../src/api-types.ts";
import { canAsk, useCampaignRecord } from "../lib/campaign-history.ts";
import {
	campaignKey,
	type TodoBoard,
	type TodoLink,
	todoKey,
} from "../lib/campaign-link.ts";
import { useConfig } from "../lib/config.ts";
import { composingKey } from "../lib/ime.ts";
import { installStyle } from "../lib/lazy-style.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { hrefFor, navigate } from "../lib/router.ts";
import { hasStandingBoard } from "../lib/todo-board.ts";
import { useTodoRecord, useTodos } from "../lib/todo-reads.ts";
import { useTodoWrites } from "../lib/todo-writes.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import historyCss from "../styles/campaign-history.css" with { type: "text" };
import css from "../styles/campaign-todos.css" with { type: "text" };
import { type CampaignProps, useKnight } from "./campaign-history.tsx";
import { CompletedTodos } from "./completed-todos.tsx";
import { TextArea } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { AssignmentHistory, TodoCreator } from "./todo-attribution.tsx";
import { TodoProgress } from "./todo-board.tsx";
import { Discussion, TodoUnavailable } from "./todo-discussion.tsx";
import { AssignmentHint, TodoSheet } from "./todo-sheet.tsx";

type Props = CampaignProps & { link: TodoLink };
type Writes = ReturnType<typeof useTodoWrites>;

function StopTurn({ writes }: { writes: Writes }) {
	const { turn } = writes;
	return (
		turn && (
			<button
				key={turn.requestId}
				type="button"
				className="secondary"
				disabled={turn.status === "stopping"}
				onClick={() => void writes.stop()}
			>
				<Icon name="stop" size={17} />
				{t("Stop")}
			</button>
		)
	);
}

function Composer({
	item,
	writes,
	available,
}: {
	item: TaskTodoView;
	writes: Writes;
	available: boolean;
}) {
	const knight = useKnight(item.assignee);
	const { draft, turn, busy } = writes;
	const text = draft?.assignment === item.assignmentVersion ? draft.text : "";
	const label = t("Discuss this to-do…");
	return (
		<footer className="task-footer todo-footer">
			{turn?.status === "uncertain" ? (
				<p role="alert">
					{t("The turn may still be running. Stop it before starting again.")}
				</p>
			) : (
				<p>
					<Icon name="moon" size={17} />
					{t("Only Start work wakes {name} for this to-do.", {
						name: knight.name,
					})}
				</p>
			)}
			<div className="todo-actions">
				<form
					className="task-composer"
					onSubmit={(e) => {
						e.preventDefault();
						writes.comment(item);
					}}
				>
					<TextArea
						rows={1}
						readOnly={busy}
						aria-label={label}
						placeholder={label}
						value={text}
						onChange={(e) =>
							writes.edit(item.assignmentVersion, e.currentTarget.value)
						}
						onKeyDown={(e) => {
							if (
								e.key !== "Enter" ||
								e.shiftKey ||
								composingKey(e.nativeEvent) ||
								(typeof matchMedia === "function" &&
									matchMedia("(pointer: coarse)").matches)
							)
								return;
							e.preventDefault();
							if (!e.repeat) writes.comment(item);
						}}
					/>
					<button
						type="submit"
						key={JSON.stringify([item.assignmentVersion, text])}
						aria-label={t("Post comment")}
						disabled={busy || !text.trim()}
					>
						<Icon name="send" size={18} />
					</button>
				</form>
				{turn ? (
					<StopTurn writes={writes} />
				) : (
					<button
						type="button"
						key={JSON.stringify([item.id, item.version, item.assignee])}
						disabled={busy || !available}
						onClick={() => void writes.start(item)}
					>
						<Icon name="bolt" size={16} />
						{t("Start work")}
					</button>
				)}
			</div>
		</footer>
	);
}

function ItemPane({
	link,
	task,
	grant,
	cause,
}: CampaignProps & { link: TodoBoard & { id: string } }) {
	const { panes } = useConfig();
	const context = useHandoff();
	const todos = useTodos(task.id, cause);
	const { record, denied } = useCampaignRecord(
		grant,
		todos.refresh,
		task,
		link.kind === "campaign" ? link.conversationId : undefined,
		todos.refresh.revision,
	);
	const detail = useTodoRecord(
		grant,
		todos,
		link,
		denied
			? "denied"
			: link.kind === "standing" || record
				? "ready"
				: "checking",
	);
	const { memory, item, current } = detail;
	const writes = useTodoWrites(grant, link, memory, current);
	const [assigning, assign] = useState<number>();
	const knight = useKnight(item?.assignee ?? null);
	const back = () =>
		navigate(
			"tasks",
			link.kind === "campaign"
				? campaignKey(task.id, link.conversationId)
				: `task:${task.id}`,
		);
	const blocked = detail.denied;
	useLayoutEffect(() => {
		if (blocked) assign(undefined);
	}, [blocked]);
	const title = blocked ? t("To-do") : (item?.title ?? t("Loading…"));
	const ready = item && !blocked && (link.kind === "standing" || record);
	const writable =
		ready &&
		item.result === null &&
		task.status === "open" &&
		(link.kind === "standing" ||
			(record && !record.closed && canAsk(task, record)));
	const available =
		context?.rules.some((r) => r.name === item?.assignee) ?? false;
	return (
		<section className="task-detail campaign-thread todo-detail">
			<header className="campaign-header">
				<button
					type="button"
					className="task-return"
					onClick={back}
					aria-label={
						record
							? t("Back to campaign {number}", { number: record.number })
							: t("Task overview")
					}
				>
					<Icon name="back" />
				</button>
				{!context?.phone && (
					<span className="todo-emblem">
						<Icon name="list" size={30} />
					</span>
				)}
				<div className="todo-heading">
					<h2 className="task-clip" title={title}>
						{title}
					</h2>
					<small>
						{t("To-do for {title}", {
							title: task.title || t("Untitled task"),
						})}
						{ready && !context?.phone && (
							<>
								{" "}
								· <TodoCreator item={item} />
							</>
						)}
					</small>
				</div>
				{panes.includes("workspace") && (
					<a
						className="icon-button"
						href={hrefFor("workspace")}
						aria-label={t("Files")}
					>
						<Icon name="file" size={18} />
					</a>
				)}
				<button
					className="icon-button"
					type="button"
					aria-label={t("Refresh to-dos")}
					onClick={() => memory.refresh()}
				>
					<Icon name="refresh" size={18} />
				</button>
			</header>
			{blocked ? (
				<TodoUnavailable />
			) : !ready ? (
				<p role="status">{t("Loading…")}</p>
			) : (
				<>
					<div className="task-content">
						<dl className="todo-facts">
							<dt>{t("Assignee")}</dt>
							<dd>
								<TaskPortrait agent={knight} size={22} />
								{knight.name}
								{writable && (
									<button
										key={item.version}
										type="button"
										className="secondary"
										aria-label={t("Change assignee")}
										disabled={writes.busy}
										onClick={() => assign(item.version)}
									>
										{t("Change")}
										<Icon name="chevron" size={15} />
									</button>
								)}
							</dd>
							<dt>{t("Progress")}</dt>
							<dd>
								{item.result === null ? (
									<TodoProgress progress={item.progress} />
								) : (
									t("Completed")
								)}
							</dd>
							<dt>{t("Prerequisites")}</dt>
							<dd>
								{item.unmetDependencies
									? plural(
											item.unmetDependencies,
											"{count} outstanding",
											"{count} outstanding prerequisites",
										)
									: item.dependencies.length
										? t("All satisfied")
										: t("None")}
							</dd>
							{context?.phone && (
								<>
									<dt>{t("Entry")}</dt>
									<dd>
										<TodoCreator item={item} />
									</dd>
								</>
							)}
						</dl>
						{writable && <AssignmentHint />}
						{item.result !== null && (
							<button
								type="button"
								className="secondary"
								onClick={() =>
									navigate(
										"tasks",
										todoKey({
											kind: "completed",
											taskId: task.id,
											id: item.id,
										}),
									)
								}
							>
								{t("View recorded result")}
							</button>
						)}
						<Discussion detail={detail} />
						<AssignmentHistory grant={grant} link={link} item={item} />
						{writes.notice && (
							<p
								className="todo-notice"
								role={writes.notice.error ? "alert" : "status"}
							>
								{writes.notice.text}
							</p>
						)}
					</div>
					{writable ? (
						<Composer item={item} writes={writes} available={available} />
					) : (
						<footer className="task-footer todo-footer">
							<p>{t("Read-only")}</p>
							<StopTurn writes={writes} />
						</footer>
					)}
					{writable && assigning === item.version && (
						<TodoSheet
							kind="assign"
							item={item}
							taskId={task.id}
							current={writes.here}
							close={() => assign(undefined)}
							assign={(name, display) => writes.assign(item, name, display)}
						/>
					)}
				</>
			)}
		</section>
	);
}

export function TodoPane({ link, ...props }: Props) {
	installStyle("campaign-history", historyCss);
	installStyle("campaign-todos", css);
	if (link.kind === "completed")
		return <CompletedTodos {...props} link={link} />;
	if (link.kind === "standing" && !hasStandingBoard(props.task))
		return (
			<section className="task-detail">
				<button
					type="button"
					className="task-return"
					onClick={() => navigate("tasks", `task:${props.task.id}`)}
				>
					{t("Task overview")}
				</button>
				<TodoUnavailable />
			</section>
		);
	return <ItemPane key={todoKey(link)} {...props} link={link} />;
}
