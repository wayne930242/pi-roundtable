import type { Ref } from "react";
import { plural, translate as t } from "../lib/messages.ts";
import { hrefFor } from "../lib/router.ts";
import {
	canStart,
	conversationCount,
	groupLabel,
	matchesTarget,
	stateLabel,
	type TaskView,
	targetKey,
	targetOf,
} from "../lib/task-view.ts";
import type {
	TaskConversation,
	TaskMessage,
	TaskWorkspaceProps,
} from "../lib/task-workspace.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { segmentKey } from "../lib/work-segment.ts";
import { Icon } from "./icons.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import {
	FirstDraft,
	TaskComposer,
	type useTaskDrafts,
} from "./task-composer.tsx";
import { TaskPortrait } from "./task-index.tsx";

interface DetailProps
	extends Pick<
		TaskWorkspaceProps,
		"viewer" | "onAction" | "history" | "onFirst" | "busy" | "onRetry"
	> {
	phone: boolean;
	backRef: Ref<HTMLButtonElement>;
	view?: TaskView;
	selected?: TaskConversation;
	draft: ReturnType<typeof useTaskDrafts>;
}

function TaskHeader({
	view,
	phone,
	onAction,
	viewer,
	backRef,
	busy,
	selected,
}: DetailProps) {
	const manage = viewer === "manager";
	return (
		<div className="task-toolbar">
			{phone && (
				<button
					type="button"
					className="task-return"
					ref={backRef}
					aria-label={t("Back to task board")}
					onClick={() => onAction({ kind: "back" })}
				>
					<Icon name="back" />
					<span>{t("Task board")}</span>
				</button>
			)}
			{manage && view && (
				<>
					{view.task.status === "open" &&
						view.current.length > 0 &&
						(!selected || view.current.includes(selected)) && (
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
						)}
					<button
						type="button"
						className="icon-button task-menu"
						aria-label={t("Task actions")}
						onClick={(event) =>
							onAction({
								kind: "menu",
								taskId: view.task.id,
								anchor: event.currentTarget,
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

function ConversationList({
	chats,
	selected,
	onAction,
	previous,
}: {
	chats: TaskConversation[];
	selected?: TaskConversation;
	onAction: TaskWorkspaceProps["onAction"];
	previous: boolean;
}) {
	if (!chats.length) return null;
	return (
		<section className="task-chats">
			<h3>
				{previous ? t("Previous assignments · Read-only") : t("Conversations")}
			</h3>
			{chats.map((chat) => (
				<button
					type="button"
					className="task-chat"
					key={targetKey(chat)}
					aria-current={chat === selected ? "true" : undefined}
					onClick={() =>
						onAction({ kind: "switch", selection: targetOf(chat) })
					}
				>
					<TaskPortrait agent={chat.agent} size={28} />
					<span className="task-label">
						<span className="task-line">
							<strong className="task-clip">{chat.title}</strong>
							<span className="task-when">
								{previous
									? chat.agent.name
									: stateLabel(
											chat.invoked === false ? "ready" : chat.state,
										)}{" "}
								· {chat.updated}
							</span>
						</span>
						<span className="task-clip">
							{chat.preview || t("No messages yet.")}
						</span>
						<span className="task-clip">
							{plural(chat.messageCount, "{count} message", "{count} messages")}
							{chat.fileName && ` · ${chat.fileName}`}
						</span>
					</span>
				</button>
			))}
		</section>
	);
}

function TaskMessages({
	chat,
	messages,
}: {
	chat: TaskConversation;
	messages: readonly TaskMessage[];
}) {
	return (
		<section className="task-history">
			<h3>{t("Latest messages in “{title}”", { title: chat.title })}</h3>
			{!messages.length && <p>{t("No messages yet.")}</p>}
			{messages.map((message) => (
				<div key={message.id} className="task-message">
					<span>
						{message.from === "knight" && (
							<TaskPortrait agent={chat.agent} size={24} />
						)}
						{message.from === "knight"
							? chat.agent.name
							: message.from === "handoff"
								? t("Handoff")
								: t("You")}
					</span>
					<div>
						<MessageMarkdown source={message.text} />
						{message.files?.map((file) => (
							<a
								className="task-file"
								href={file.href}
								download={file.name}
								key={file.href}
							>
								{file.name}
							</a>
						))}
					</div>
				</div>
			))}
		</section>
	);
}

function heading(view: TaskView) {
	const { task, current, state, group } = view;
	const name = task.assignee?.name;
	return [
		name &&
			(view.invoked
				? t("Knight: {name}", { name })
				: t("Rule: {name}", { name })),
		group === "deferred" && groupLabel(group),
		current.length > 0 && conversationCount(current.length),
		state === "paused" && current.length > 1
			? t("All paused")
			: stateLabel(state),
	]
		.filter(Boolean)
		.join(" · ");
}

export function TaskDetail(props: DetailProps) {
	const { view, phone, selected, draft, onAction, viewer } = props;
	const board = useWorkVisit()?.memory.board;
	if (!view)
		return (
			<div className="task-detail">
				<TaskHeader {...props} />
				<p role="status">{t("Task unavailable.")}</p>
			</div>
		);
	const { task, current, previous } = view;
	const source = task.source;
	const history =
		selected && props.history && matchesTarget(selected, props.history)
			? props.history
			: undefined;
	const editable = viewer === "manager" && task.status === "open";
	const live = !!props.onFirst;
	const writable =
		viewer === "manager" &&
		(live || editable) &&
		selected &&
		current.includes(selected) &&
		!selected.readOnly;
	const fresh = editable && !current.length && !selected;
	const preparing = props.busy?.has(`prepare:${task.id}`) ?? false;
	const running = writable && live && selected.state === "working";
	const empty =
		writable &&
		editable &&
		live &&
		history &&
		"messages" in history &&
		!history.messages.length &&
		!running;
	const target = { taskId: task.id, assignmentVersion: task.assignmentVersion };
	return (
		<section className="task-detail" aria-label={view.title}>
			<TaskHeader {...props} />
			<div className="task-content">
				<div className="task-heading">
					<TaskPortrait agent={task.assignee} size={phone ? 44 : 64} />
					<div>
						<h2>{view.title}</h2>
						<span>{heading(view)}</span>
					</div>
				</div>
				{source && board && (
					<a
						className="work-origin"
						href={hrefFor(
							"tasks",
							source.kind === "task"
								? source.conversationId
								: segmentKey(source),
						)}
						onClick={() => {
							if (source.kind === "task")
								board.bindings.set(source.conversationId, source.taskId);
						}}
					>
						<Icon name="back" size={16} />
						{t("Open the original conversation")}
					</a>
				)}
				{task.description && <p>{task.description}</p>}
				{task.handoff && (
					<p>
						<strong>{t("Handoff summary")}</strong> {task.handoff}
					</p>
				)}
				{task.progress && <p>{task.progress}</p>}
				{!!task.events?.length && (
					<details className="task-events">
						<summary>{t("Task history")}</summary>
						<ol>
							{task.events.map((event) => (
								<li key={event.version}>
									<small>
										{event.at} · {event.by}
									</small>
									<div>{event.text}</div>
								</li>
							))}
						</ol>
					</details>
				)}
				{selected && previous.includes(selected) && (
					<button
						className="secondary task-start"
						type="button"
						onClick={() =>
							onAction({ kind: "open", selection: { taskId: task.id } })
						}
					>
						{t("Current assignment")}
					</button>
				)}
				{(fresh || empty) && (!task.assignee || canStart(task)) && (
					<button
						type="button"
						className="task-start"
						disabled={preparing}
						onClick={() =>
							onAction({
								kind: task.assignee ? "start" : "assign",
								...target,
								...(selected && { target: targetOf(selected) }),
							})
						}
					>
						{task.assignee ? t("Start knight") : t("Assign rule")}
					</button>
				)}
				<ConversationList
					chats={current}
					selected={selected}
					previous={false}
					onAction={onAction}
				/>
				<ConversationList
					chats={previous}
					selected={selected}
					previous
					onAction={onAction}
				/>
				{live && selected && current.includes(selected) && (
					<FirstDraft
						chat={selected}
						draft={draft}
						writable={
							!!(writable && !running && history && "messages" in history)
						}
					/>
				)}
				{selected &&
					(!history ? (
						<p role="status">{t("Loading…")}</p>
					) : "error" in history ? (
						<p role="alert">
							{history.error}{" "}
							{props.onRetry && (
								<button type="button" onClick={props.onRetry}>
									{t("Try again")}
								</button>
							)}
						</p>
					) : (
						<TaskMessages
							key={targetKey(selected)}
							chat={selected}
							messages={history.messages}
						/>
					))}
				{!selected && current.length > 0 && (
					<p role="status">{t("Choose a conversation.")}</p>
				)}
				{selected && !writable && <p>{t("Read-only")}</p>}
			</div>
			{running && (editable || props.busy?.has(targetKey(selected))) && (
				<button
					className="task-stop"
					type="button"
					disabled={props.busy?.has(`stop:${targetKey(selected)}`)}
					onClick={() => onAction({ kind: "stop", target: targetOf(selected) })}
				>
					{t("Stop")}
				</button>
			)}
			{writable && !running && history && "messages" in history && (
				<TaskComposer
					key={targetKey(selected)}
					chat={selected}
					draft={draft}
					reopen={!editable}
				/>
			)}
			{fresh && task.assignee && live && (
				<TaskComposer chat={target} draft={draft} disabled={preparing} />
			)}
		</section>
	);
}
