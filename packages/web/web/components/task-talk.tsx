import {
	lazy,
	type ReactNode,
	Suspense,
	useMemo,
	useSyncExternalStore,
} from "react";
import type { useBoard } from "../lib/board-state.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { useHeard, useTaskNotes } from "../lib/note-live.ts";
import type { PageState } from "../lib/page-state.ts";
import { checked } from "../lib/task-check.ts";
import { requiresWorkStart, targetKey, targetOf } from "../lib/task-view.ts";
import type { TaskMessage } from "../lib/task-workspace.ts";
import { ClosedChoice } from "./campaign-thread.tsx";
import { HandoffEditor } from "./handoff-editor.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { Talk } from "./talk.tsx";
import { TalkComposer } from "./talk-composer.tsx";
import { TaskCheck } from "./task-check.tsx";
import { FirstDraft, type useTaskDrafts } from "./task-composer.tsx";
import { UnsentDocument } from "./task-detail.tsx";
import { TaskHandoff } from "./task-handoff.tsx";
import { TaskNeeds } from "./task-needs.tsx";
import { TaskNotes } from "./task-notes.tsx";
import type { Turn } from "./turns.tsx";
import { VaultWait } from "./vault-wait.tsx";
import { BranchText } from "./work-branch.tsx";

const Attachments = lazy(() =>
	import("./attachments.tsx").then((m) => ({ default: m.TaskAttachments })),
);

interface TalkProps {
	board: ReturnType<typeof useBoard>;
	state: PageState;
	draft: ReturnType<typeof useTaskDrafts>;
	/** The messages as they were written, for taking a passage along. */
	raw: boolean;
	/** Puts the caret in the box. */
	goOn(): void;
}

/** What the page draws of the conversation before anything is known of it: nothing that could be wrong. */
const NONE: readonly TaskMessage[] = [];

/** The open conversation of a task: what was said, what waits for the person, and the box to go on. */
export function TaskTalk(props: TalkProps) {
	const { board, state } = props;
	const { data } = board;
	const { task } = data;
	const check = checked(state.summary);
	// The findings are only in a read of the task itself.
	if (check)
		return (
			<TaskCheck
				task={task ?? state.summary}
				check={checked(task ?? state.summary) ?? check}
				standing={board.standing}
			/>
		);
	if (state.draft)
		return task ? (
			<HandoffEditor original={task} onClose={() => undefined} />
		) : (
			<div className="talk" />
		);
	return <Conversation {...props} />;
}

function Conversation({ board, state, draft, raw, goOn }: TalkProps) {
	const { data, writes } = board;
	const { chat, past, said, sure, running, stranded, summary, view } = state;
	const { task } = view;
	const editable = task.status === "open";
	const { history, talk } = data;
	const unread = history && "error" in history ? history.error : undefined;
	const unlinked = {
		taskId: task.id,
		assignmentVersion: task.assignmentVersion,
	};
	const box = draft(chat ?? unlinked, !editable);
	const written = useSyncExternalStore(box.subscribe, box.read, box.read);

	const document =
		chat &&
		!talk?.earlier &&
		task.work?.initial?.conversationId === chat.conversationId &&
		said?.messages[0]?.from !== "handoff"
			? task.work.initial.document
			: undefined;
	const heard = useHeard(said?.messages);
	const messages = heard ?? NONE;
	const agent = chat?.agent;
	// Every read brings the agent as a new object, and only its name and its face are drawn.
	const face = JSON.stringify(agent);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `face` stands for the agent
	const turns = useMemo((): Turn[] => {
		const author = {
			you: { kind: "mine", author: t("You") },
			knight: {
				kind: "other",
				author: agent?.name ?? t("Knight"),
				...(agent && { agent }),
			},
			handoff: { kind: "mine", author: t("Handoff") },
		} as const;
		const rows = messages.map(
			(message): Turn => ({
				...author[message.from],
				id: message.id,
				at: message.at,
				body: (
					<>
						<BranchText message={message} raw={raw}>
							{message.from === "handoff" ? (
								<>
									<small className="turn-tag">{t("Handoff")}</small>
									<TaskHandoff text={message.text} />
								</>
							) : (
								<MessageMarkdown source={message.text} />
							)}
						</BranchText>
						{!!message.files?.length && (
							<Suspense fallback={<section className="attachments" />}>
								<Attachments files={message.files} />
							</Suspense>
						)}
					</>
				),
			}),
		);
		return document === undefined
			? rows
			: [
					{
						...author.handoff,
						id: "document",
						body: (
							<>
								<small className="turn-tag">{t("Handoff")}</small>
								<div className="work-text">{document}</div>
							</>
						),
					},
					...rows,
				];
	}, [messages, raw, document, face]);

	// What was just sent stands among the messages until the host has it there itself.
	const last = messages.findLast((message) => message.from === "you");
	const sent =
		written?.status === "sending" && last?.text !== written.text
			? written.text
			: undefined;
	const all = useMemo(
		(): Turn[] =>
			sent === undefined
				? turns
				: [
						...turns,
						{
							id: "sending",
							kind: "mine",
							author: t("You"),
							pending: true,
							body: <MessageMarkdown source={sent} />,
						},
					],
		[turns, sent],
	);

	const { timeZone } = useConfig();
	const notes = useTaskNotes(
		chat?.conversationId,
		heard,
		{ more: !!talk?.earlier, typing: running || !sure, read: data.read },
		data.refresh,
		timeZone,
	);
	const rows = useMemo(() => notes?.among(all) ?? all, [notes, all]);

	const closed = said?.campaignClosed === true;
	const usable = !!chat && !past && !chat.readOnly && !stranded;
	const open = chat
		? usable && !closed && !unread
		: editable &&
			!!task.assignee &&
			!stranded &&
			!requiresWorkStart(task) &&
			!task.standing;
	const nothing = said && !said.messages.length && document === undefined;
	const fresh = !chat || (said ? !!nothing : chat.invoked === false);
	const hold =
		!sure || running || (chat ? !said : writes.busy.has(`prepare:${task.id}`));
	const foot = (text: string, action?: ReactNode) => (
		<p className="talk-foot">
			{text} {action}
		</p>
	);
	return (
		<>
			<Talk
				// Only the list belongs to one conversation: the box keeps its caret when the first message makes one.
				key={chat?.conversationId ?? ""}
				place={chat ? targetKey(chat) : `task:${task.id}`}
				turns={chat && !said ? undefined : rows}
				notes={notes?.shown}
				earlier={!!talk?.earlier}
				older={talk?.older ?? (async () => undefined)}
				origin={<TaskNotes task={task.id} made={summary.createdAt} />}
			>
				{fresh && sent === undefined && (said || !chat) && (
					<p className="talk-empty">
						{!task.assignee
							? t("Nobody has this task yet. Assign a knight to begin.")
							: task.standing
								? t("No campaign has started yet.")
								: t("Nothing has been said yet.")}
					</p>
				)}
				{(unread || talk?.failed) && (
					<p role="alert">
						{unread ?? t("Could not load this conversation.")}{" "}
						<button
							type="button"
							className="link-button"
							onClick={data.refresh}
						>
							{t("Try again")}
						</button>
					</p>
				)}
				{(running || written?.status === "sending") && (
					<div className="progress talk-progress" role="status">
						<div className="progress-head">
							<span className="progress-bar" aria-hidden="true" />
							<span className="progress-label">
								{t("{name} is working…", {
									name: task.assignee?.name ?? t("Knight"),
								})}
							</span>
						</div>
					</div>
				)}
				<TaskNeeds board={board} state={state} goOn={goOn} />
			</Talk>
			{sure && task.work && (
				<div className="talk-unsent">
					<UnsentDocument task={task} />
				</div>
			)}
			{chat && !past && (
				<FirstDraft chat={chat} draft={draft} writable={open && !hold} />
			)}
			{!past && <VaultWait task={task.id} />}
			{closed && usable && data.task ? (
				<div className="talk-choice">
					<ClosedChoice
						task={data.task}
						grant={data.grant}
						cause={data.cause}
						cid={chat.conversationId}
						retry={data.refresh}
						supportsStanding={!!data.book?.standing}
					/>
				</div>
			) : open ? (
				<TalkComposer
					hint={fresh ? t("Send the first message…") : t("Go on…")}
					draft={written}
					edit={box.edit}
					send={() => void box.send()}
					lock={chat ? targetKey(chat) : `prepare:${task.id}`}
					hold={hold}
				>
					{!editable && (
						<p className="composer-hint">
							{t("Sending a message reopens this task.")}
						</p>
					)}
				</TalkComposer>
			) : stranded ? (
				foot(t("Assign another knight before starting work."))
			) : past ? (
				foot(
					t("This conversation is from an earlier assignment. Read-only."),
					<button
						type="button"
						className="link-button"
						onClick={() =>
							board.action({
								kind: "open",
								selection: view.current[0]
									? targetOf(view.current[0])
									: { taskId: summary.id },
							})
						}
					>
						{t("Current assignment")}
					</button>,
				)
			) : chat ? (
				foot(t("Read-only"))
			) : null}
		</>
	);
}
