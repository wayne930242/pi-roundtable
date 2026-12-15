import type { Ref } from "react";
import { plural, translate as t } from "../lib/messages.ts";
import {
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
import { Icon } from "./icons.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { TaskComposer, type useTaskDrafts } from "./task-composer.tsx";
import { TaskPortrait } from "./task-index.tsx";

interface DetailProps
	extends Pick<TaskWorkspaceProps, "viewer" | "onAction" | "history"> {
	phone: boolean;
	backRef: Ref<HTMLButtonElement>;
	view?: TaskView;
	selected?: TaskConversation;
	draft: ReturnType<typeof useTaskDrafts>;
}

function TaskHeader({ view, phone, onAction, viewer, backRef }: DetailProps) {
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
					{view.task.status === "open" && view.current.length > 0 && (
						<button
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
								{previous ? chat.agent.name : stateLabel(chat.state)} ·{" "}
								{chat.updated}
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
						{message.from === "knight" ? chat.agent.name : t("You")}
					</span>
					<MessageMarkdown source={message.text} />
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
			(current.length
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
	if (!view)
		return (
			<div className="task-detail">
				<TaskHeader {...props} />
				<p role="status">{t("Task unavailable.")}</p>
			</div>
		);
	const { task, current, previous } = view;
	const history =
		selected && props.history && matchesTarget(selected, props.history)
			? props.history
			: undefined;
	const editable = viewer === "manager" && task.status === "open";
	const writable = editable && selected && current.includes(selected);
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
				{task.description && <p>{task.description}</p>}
				{task.handoff && (
					<p>
						<strong>{t("Handoff summary")}</strong> {task.handoff}
					</p>
				)}
				{task.progress && <p>{task.progress}</p>}
				{!current.length && editable && (
					<button
						type="button"
						className="task-start"
						onClick={() =>
							onAction({
								kind: task.assignee ? "start" : "assign",
								taskId: task.id,
								assignmentVersion: task.assignmentVersion,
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
				{selected &&
					(!history ? (
						<p role="status">{t("Loading…")}</p>
					) : "error" in history ? (
						<p role="alert">{history.error}</p>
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
			{writable && history && "messages" in history && (
				<TaskComposer key={targetKey(selected)} chat={selected} draft={draft} />
			)}
		</section>
	);
}
