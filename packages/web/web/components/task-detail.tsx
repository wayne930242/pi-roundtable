import {
	type ReactNode,
	type Ref,
	useContext,
	useState,
	useSyncExternalStore,
} from "react";
import { ConfigContext } from "../lib/config.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { usePane } from "../lib/pane.ts";
import { assigned } from "../lib/task-board-model.ts";
import {
	canStart,
	conversationCount,
	groupLabel,
	matchesTarget,
	requiresWorkStart,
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
import { documentOf, useHandoff } from "../lib/work-handoff.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { WorkOrigin } from "./handoff-editor.tsx";
import { Icon } from "./icons.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import {
	FirstDraft,
	TaskComposer,
	type useTaskDrafts,
} from "./task-composer.tsx";
import { TaskHandoff } from "./task-handoff.tsx";
import { NewConversation, TaskHeader } from "./task-header.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { TaskWaiting } from "./task-waiting.tsx";
import { WebhookButton } from "./webhook-button.tsx";
import { BranchText, BranchTools } from "./work-branch.tsx";

interface DetailProps
	extends Pick<
		TaskWorkspaceProps,
		"viewer" | "onAction" | "history" | "onFirst" | "busy" | "onRetry"
	> {
	phone: boolean;
	tabs?: ReactNode;
	closedFooter?: ReactNode;
	backRef: Ref<HTMLButtonElement>;
	view?: TaskView;
	selected?: TaskConversation;
	draft: ReturnType<typeof useTaskDrafts>;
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
	raw,
	document,
}: {
	raw: boolean;
	document?: string;
	chat: TaskConversation;
	messages: readonly TaskMessage[];
}) {
	return (
		<section className="task-history">
			<h3>{t("Latest messages in “{title}”", { title: chat.title })}</h3>
			{document && messages[0]?.from !== "handoff" && (
				<div className="task-message">
					<span>{t("Handoff")}</span>
					<div className="work-text">{document}</div>
				</div>
			)}
			{!messages.length && !document && <p>{t("No messages yet.")}</p>}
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
						<BranchText message={message} raw={raw}>
							{message.from === "handoff" ? (
								<TaskHandoff text={message.text} />
							) : (
								<MessageMarkdown source={message.text} />
							)}
						</BranchText>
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

function heading(view: TaskView, quick: boolean, steady: boolean) {
	const { task, current, state, group } = view;
	const name = task.assignee?.name;
	return [
		name && assigned(name, view.invoked || steady),
		group === "deferred" && (!quick || !view.invoked) && groupLabel(group),
		current.length > 0 && conversationCount(current.length),
		state === "paused" && current.length > 1
			? t("All paused")
			: stateLabel(state),
	]
		.filter(Boolean)
		.join(" · ");
}

function UnsentDocument({ task }: Pick<TaskView, "task">) {
	const board = useWorkVisit()?.memory.board;
	const key = `task:${task.id}`;
	const local = useSyncExternalStore(
		board?.changed.subscribe ?? (() => () => {}),
		() => board?.handoffs.get(key),
	);
	if (!local || !task.events || (local.sourced && !task.source)) return null;
	return (
		<details className="work-text">
			<summary>{t("Unsent draft")}</summary>
			<p>{local.title}</p>
			<pre className="branch-raw">{documentOf(local)}</pre>
		</details>
	);
}

export function TaskDetail(props: DetailProps) {
	const { view, phone, selected, draft, onAction, viewer } = props;
	const context = useHandoff();
	const legacy = useContext(ConfigContext)?.app?.legacyNavigation;
	const quick = !!context && !legacy;
	const steady = !!usePane();
	const [raw, setRaw] = useState(false);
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
	const closed = history && "messages" in history && history.campaignClosed;
	const editable = viewer === "manager" && task.status === "open";
	const live = !!props.onFirst;
	const writable =
		viewer === "manager" &&
		(live || editable) &&
		selected &&
		current.includes(selected) &&
		!selected.readOnly;
	const unstarted =
		history &&
		"messages" in history &&
		(history.requiresReassignment ||
			(task.fixedAssignee && !history.messages.length));
	const canSend =
		writable && !unstarted && (!closed || (editable && !!props.closedFooter));
	const fresh =
		editable && !requiresWorkStart(task) && !current.length && !selected;
	const preparing = props.busy?.has(`prepare:${task.id}`) ?? false;
	const running = writable && live && selected.state === "working";
	const empty =
		writable &&
		editable &&
		live &&
		history &&
		"messages" in history &&
		!closed &&
		!history.messages.length &&
		!requiresWorkStart(task) &&
		!running;
	const target = { taskId: task.id, assignmentVersion: task.assignmentVersion };
	const branch = viewer === "manager" &&
		selected &&
		history &&
		"messages" in history && (
			<BranchTools
				key={`branch:${targetKey(selected)}`}
				labeled={quick}
				source={{
					kind: "task",
					taskId: task.id,
					conversationId: selected.conversationId,
				}}
				title={view.title}
				draftKey={targetKey(selected)}
				messages={history.messages}
				raw={raw}
				toggle={() => setRaw(!raw)}
			/>
		);
	const reassign =
		editable &&
		(task.fixedAssignee || unstarted) &&
		(!task.work || task.work.initial) &&
		(fresh || (writable && unstarted && !running));
	const assigned = task.assignee && !reassign;
	const offerStart =
		reassign || ((fresh || empty) && (!task.assignee || canStart(task)));
	const start = offerStart && (
		<button
			type="button"
			className="task-start"
			disabled={preparing}
			onClick={() =>
				onAction({
					kind: assigned ? "start" : "assign",
					...target,
					...(selected && { target: targetOf(selected) }),
				})
			}
		>
			{assigned ? t("Start knight") : t("Assign rule")}
		</button>
	);
	const stop = running &&
		(editable || props.busy?.has(targetKey(selected))) && (
			<button
				key={context?.writes.stopKey ?? targetKey(selected)}
				className="task-stop"
				type="button"
				disabled={props.busy?.has(`stop:${targetKey(selected)}`)}
				onClick={() => onAction({ kind: "stop", target: targetOf(selected) })}
			>
				{t("Stop")}
			</button>
		);
	const version = task.version;
	const canDecide =
		quick &&
		version !== undefined &&
		viewer === "manager" &&
		!task.standing &&
		!preparing &&
		!unstarted &&
		!start &&
		!stop &&
		(!selected ||
			(current.includes(selected) &&
				!selected.readOnly &&
				history &&
				"messages" in history));
	const decision =
		canDecide &&
		(task.status === "completed"
			? "reopen"
			: view.state === "paused"
				? "complete"
				: undefined);
	const promoted =
		quick && offerStart && !assigned ? "assign" : decision || undefined;
	return (
		<section
			className="task-detail"
			data-quick={quick || undefined}
			aria-label={view.title}
		>
			<TaskHeader
				{...props}
				quick={quick}
				promoted={promoted}
				branch={!quick && branch}
				history={history}
				original={{ raw, toggle: () => setRaw(!raw) }}
			/>
			{selected &&
				current.includes(selected) &&
				!closed &&
				history &&
				"messages" in history && <TaskWaiting target={selected} />}
			<div className="task-content">
				<div className="task-heading">
					<TaskPortrait agent={task.assignee} size={phone ? 44 : 64} />
					<div>
						<h2>{view.title}</h2>
						<span>{heading(view, quick, steady)}</span>
					</div>
					{quick && viewer === "manager" && (
						<div className="task-next">
							{stop ||
								start ||
								(decision && version !== undefined && (
									<button
										type="button"
										key={`${task.id}:${version}`}
										disabled={props.busy?.has(`task:${task.id}`)}
										onClick={() =>
											void context.writes.change({
												version,
												change: { kind: decision },
											})
										}
									>
										<Icon
											name={decision === "complete" ? "check" : "refresh"}
											size={16}
										/>
										{decision === "complete" ? t("Complete task") : t("Reopen")}
									</button>
								))}
							<WebhookButton view={view} />
							{branch}
						</div>
					)}
				</div>
				{props.tabs}
				{source && <WorkOrigin source={source} />}
				{viewer === "manager" && task.work && <UnsentDocument task={task} />}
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
				{reassign && <p>{t("Assign another knight before starting work.")}</p>}
				{!quick && start}
				{quick && <NewConversation {...props} />}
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
							!!(canSend && !running && history && "messages" in history)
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
							raw={raw}
							document={
								task.work?.initial?.conversationId === selected.conversationId
									? task.work.initial.document
									: undefined
							}
						/>
					))}
				{!selected && current.length > 0 && (
					<p role="status">{t("Choose a conversation.")}</p>
				)}
				{selected && !canSend && <p>{t("Read-only")}</p>}
			</div>
			{!quick && stop}
			{canSend &&
				!running &&
				history &&
				"messages" in history &&
				(closed ? (
					props.closedFooter
				) : (
					<TaskComposer
						key={targetKey(selected)}
						chat={selected}
						draft={draft}
						reopen={!editable}
					/>
				))}
			{fresh && assigned && live && (
				<TaskComposer chat={target} draft={draft} disabled={preparing} />
			)}
		</section>
	);
}
