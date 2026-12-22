import {
	useContext,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import type { CampaignRecord } from "../../src/api-types.ts";
import { canAsk, useCampaignRecord } from "../lib/campaign-history.ts";
import { installCampaignHistoryStyle } from "../lib/campaign-history-style.ts";
import { type CampaignMode, campaignKey } from "../lib/campaign-link.ts";
import { composingKey } from "../lib/ime.ts";
import { translate as t } from "../lib/messages.ts";
import { navigate } from "../lib/router.ts";
import { useCampaignRepeat } from "../lib/standing-overview.ts";
import type { useStandingProposal } from "../lib/standing-proposal.ts";
import { matchesTarget, targetKey, targetOf } from "../lib/task-view.ts";
import type { TaskConversation, TaskHistory } from "../lib/task-workspace.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import {
	type TaskDraft,
	taskMemory,
	useWorkVisit,
} from "../lib/work-return.ts";
import { CampaignMenu } from "./campaign-head.tsx";
import { CampaignHint } from "./campaign-hint.tsx";
import { type CampaignProps, Closing, useKnight } from "./campaign-history.tsx";
import { TextArea } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";
import { SendNote, SendNotes } from "./send-note.tsx";
import { StandingProposal, visibleRequests } from "./standing-proposal.tsx";
import { TaskComposer, useTaskDrafts } from "./task-composer.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { TaskWaiting } from "./task-waiting.tsx";
import { OpenTodos } from "./todo-board.tsx";

function CampaignComposer({
	record,
	task,
	grant,
	cause,
	supportsStanding,
}: Pick<ThreadProps, "task" | "grant" | "cause" | "supportsStanding"> & {
	record: CampaignRecord;
}) {
	const { version } = task;
	const repeat = useCampaignRepeat(task, grant, cause, supportsStanding);
	const visit = useWorkVisit();
	const [board] = useState(() => visit?.memory.board ?? taskMemory());
	const context = useHandoff();
	const key = targetKey(record);
	const [selected, choose] = useState(() => board.campaignMode.get(key));
	const mode = selected === "again" && !repeat ? undefined : selected;
	const draftKey = JSON.stringify({ ...targetOf(record), mode });
	const draft = useSyncExternalStore(board.changed.subscribe, () =>
		mode ? board.drafts.get(draftKey) : undefined,
	);
	// A closing may overtake an edit or a rejected ordinary send. Only the
	// owner can classify that text, never overwrite a mode's pending retry.
	const ordinary = useSyncExternalStore(board.changed.subscribe, () =>
		board.drafts.get(key),
	);
	const tell = useContext(SendNotes);
	const lock = mode === "again" ? `repeat:${key}` : key;
	const busy = draft?.status === "sending" || context?.writes.busy.has(key);
	const select = (next: CampaignMode) => {
		board.campaignMode.set(key, next);
		choose(next);
	};
	function save(value?: TaskDraft) {
		if (value?.text) board.drafts.set(draftKey, value);
		else board.drafts.delete(draftKey);
		board.changed.emit();
	}
	async function send() {
		if (
			!context ||
			!mode ||
			!draft?.text.trim() ||
			busy ||
			board.drafts.get(draftKey) !== draft
		)
			return;
		const { text } = draft;
		const requestId = draft.requestId ?? crypto.randomUUID();
		const pending: TaskDraft = { text, requestId, status: "sending" };
		save(pending);
		const result = await context.writes.campaign(record, mode, text, requestId);
		if (board.drafts.get(draftKey) !== pending) return;
		if (result === "unsaved") save({ text, status: "editing" });
		else save(result ? undefined : { text, status: "failed", requestId });
	}
	const label =
		mode === "followup"
			? t("Ask about campaign {number}…", { number: record.number })
			: t("What should the new campaign do?");
	return (
		<footer className="task-footer campaign-footer">
			<strong>{t("What’s next")}</strong>
			<div className="campaign-mode">
				<button
					type="button"
					aria-pressed={mode === "followup"}
					disabled={busy}
					onClick={() => select("followup")}
				>
					{t("Follow up in campaign {number}", { number: record.number })}
				</button>
				{repeat && (
					<button
						type="button"
						aria-pressed={mode === "again"}
						disabled={busy}
						onClick={() => select("again")}
					>
						{t("Do it again · New campaign")}
					</button>
				)}
			</div>
			<CampaignHint record={record} repeat={repeat} />
			{ordinary && ordinary.status !== "sending" && (
				<div className="task-unlinked">
					<details>
						<summary>{t("Unsent draft")}</summary>
						<p>{ordinary.text}</p>
					</details>
					{mode && !busy && !draft && (
						<button
							type="button"
							className="secondary"
							onClick={() => {
								if (
									board.drafts.get(key) !== ordinary ||
									board.drafts.has(draftKey) ||
									board.campaignMode.get(key) !== mode
								)
									return;
								board.drafts.delete(key);
								save({ text: ordinary.text, status: "editing" });
							}}
						>
							{t("Restore draft")}
						</button>
					)}
				</div>
			)}
			{(draft?.status === "failed" || ordinary?.status === "failed") && (
				<SendNote lock={draft?.status === "failed" ? lock : key} />
			)}
			{mode && (
				<form
					className="task-composer"
					onSubmit={(event) => {
						event.preventDefault();
						void send();
					}}
				>
					<TextArea
						rows={1}
						value={draft?.text ?? ""}
						readOnly={busy}
						placeholder={label}
						aria-label={label}
						onChange={(event) => {
							if (draft?.status === "failed") tell?.(undefined, lock);
							save({ text: event.currentTarget.value, status: "editing" });
						}}
						onKeyDown={(event) => {
							if (
								event.key !== "Enter" ||
								event.shiftKey ||
								event.repeat ||
								composingKey(event.nativeEvent) ||
								(typeof matchMedia === "function" &&
									matchMedia("(pointer: coarse)").matches)
							)
								return;
							event.preventDefault();
							void send();
						}}
					/>
					{/* Replacing the button cancels a pointer or Space gesture that began
					    before the owner saw this revision, mode, campaign number or text. */}
					<button
						key={JSON.stringify([
							draftKey,
							version,
							record.number,
							record.total,
							draft?.text,
						])}
						type="submit"
						aria-label={busy ? t("Sending…") : t("Send")}
						disabled={busy || !draft?.text.trim()}
					>
						<Icon name="send" />
					</button>
				</form>
			)}
		</footer>
	);
}

interface ThreadProps extends CampaignProps {
	supportsStanding: boolean;
	standing?: ReturnType<typeof useStandingProposal>;
	cid: string;
	chat?: TaskConversation;
	history?: TaskHistory;
	retry(): void;
}

/** Preserve the board's original URL, branch tools and navigation. An
 * unavailable or older record never turns a known closing into an open chat. */
export function ClosedChoice({
	task,
	grant,
	cause,
	cid,
	retry,
	supportsStanding,
}: Pick<
	ThreadProps,
	"task" | "grant" | "cause" | "cid" | "retry" | "supportsStanding"
>) {
	installCampaignHistoryStyle();
	const { record, denied } = useCampaignRecord(grant, cause, task, cid);
	if (denied || (record && !record.closing))
		return <Unavailable retry={retry} />;
	if (!record) return <p role="status">{t("Loading…")}</p>;
	if (!canAsk(task, record)) return <p>{t("Read-only")}</p>;
	return (
		<CampaignComposer
			key={targetKey(record)}
			record={record}
			task={task}
			grant={grant}
			cause={cause}
			supportsStanding={supportsStanding}
		/>
	);
}

function Unavailable({ retry }: Pick<ThreadProps, "retry">) {
	return (
		<>
			<p role="alert">{t("Campaigns unavailable. Refresh to try again.")}</p>
			<button type="button" onClick={retry}>
				{t("Try again")}
			</button>
		</>
	);
}

export function CampaignThread({
	standing,
	supportsStanding,
	cid,
	chat,
	history,
	task,
	grant,
	cause,
	action,
	retry,
}: ThreadProps) {
	installCampaignHistoryStyle();
	const { record, denied } = useCampaignRecord(grant, cause, task, cid);
	const context = useHandoff();
	const knight = useKnight(record?.agent ?? null);
	const drafts = useTaskDrafts(
		context?.writes.onSend ?? (() => false),
		context?.writes.onFirst,
	);
	const back = () => navigate("tasks", campaignKey(task.id));
	const scroll = useRef<HTMLDivElement>(null);
	const board = useWorkVisit()?.memory.board;
	const key = campaignKey(task.id, cid);
	const ready = !!record && !!history && "messages" in history;
	const proposals =
		standing && !standing.failed
			? visibleRequests(standing.rows, cid)?.length
			: 0;
	useLayoutEffect(() => {
		const box = scroll.current;
		if (!ready || !board || !box) return;
		box.scrollTop =
			board.position.get(key) ?? (proposals ? 0 : box.scrollHeight);
		const initial = box.scrollTop;
		return () => {
			// The inbox can arrive after history. Its provisional bottom is not a
			// reader's position, but a saved or manually chosen position still wins.
			if (proposals !== undefined || box.scrollTop !== initial)
				board.position.set(key, box.scrollTop);
		};
	}, [ready, board, key, proposals]);
	if (
		denied ||
		!chat ||
		(history && "error" in history) ||
		(record &&
			(!matchesTarget(chat, record) ||
				(history && !matchesTarget(history, record))))
	)
		return (
			<section className="task-detail">
				<button type="button" className="task-return" onClick={back}>
					<Icon name="back" />
					{t("Campaigns")}
				</button>
				<Unavailable retry={retry} />
			</section>
		);
	if (!record) return <p role="status">{t("Loading…")}</p>;
	const writable = canAsk(task, record) && !chat.readOnly;
	const stop = writable && chat.state === "working" && (
		<button
			key={context?.writes.stopKey ?? targetKey(chat)}
			className="task-stop"
			type="button"
			disabled={context?.writes.busy.has(`stop:${targetKey(chat)}`)}
			onClick={() => action({ kind: "stop", target: targetOf(chat) })}
		>
			{t("Stop")}
		</button>
	);
	// The exact running request can still be stopped while a closing retires
	// the composer and the remaining transcript has not arrived.
	if (!history)
		return (
			<section className="task-detail campaign-thread">
				<p role="status">{t("Loading…")}</p>
				{context?.writes.stopKey && stop}
			</section>
		);
	const closed = record.closed || history.campaignClosed === true;
	return (
		<section className="task-detail campaign-thread">
			<header className="campaign-header">
				<button
					type="button"
					className="task-return"
					aria-label={t("Back to campaigns")}
					onClick={back}
				>
					<Icon name="back" />
				</button>
				<TaskPortrait agent={knight} size={context?.phone ? 32 : 60} />
				<div>
					<h2>{t("Campaign {number}", { number: record.number })}</h2>
					<small>
						{task.title || t("Untitled task")} ·{" "}
						{closed ? t("Closed") : t("Not closed")}
					</small>
				</div>
				<CampaignMenu task={task} action={action} />
			</header>
			{!closed &&
				record.taskId === task.id &&
				record.assignmentVersion === task.assignmentVersion && (
					<TaskWaiting target={record} />
				)}
			{context?.todos && !closed && (
				<OpenTodos
					board={{ kind: "campaign", taskId: task.id, conversationId: cid }}
					grant={grant}
					cause={cause}
					writable={writable}
				/>
			)}
			<div className="task-content" ref={scroll}>
				{standing && (
					<StandingProposal model={standing} cid={cid} closed={closed} />
				)}
				{record.closing && <Closing closing={record.closing} />}
				{history.messages.map((message) => (
					<div
						className="campaign-message"
						key={message.id}
						data-from={message.from}
					>
						{message.from === "knight" && (
							<TaskPortrait agent={knight} size={28} />
						)}
						<div>
							{message.from !== "you" && (
								<small>
									{message.from === "knight" ? knight.name : t("Handoff")}
								</small>
							)}
							{message.from === "handoff" ? (
								<div className="work-text">{message.text}</div>
							) : (
								<MessageMarkdown source={message.text} />
							)}
							{message.files?.map((file) => (
								<a
									key={file.href}
									className="task-file"
									href={file.href}
									download={file.name}
								>
									{file.name}
								</a>
							))}
						</div>
					</div>
				))}
				{chat.state === "failed" && (
					<p role="alert">
						{t(
							"This turn ended with an error, so nothing was answered. What you wrote is kept.",
						)}
					</p>
				)}
			</div>
			{!writable ? (
				<p>{t("Read-only")}</p>
			) : stop ? (
				stop
			) : record.closing ? (
				<CampaignComposer
					key={targetKey(record)}
					record={record}
					task={task}
					grant={grant}
					cause={cause}
					supportsStanding={supportsStanding}
				/>
			) : closed ? (
				<Unavailable retry={retry} />
			) : (
				<TaskComposer
					chat={chat}
					draft={drafts}
					direct={context?.todos}
					campaignNumber={context?.todos ? record.number : undefined}
				/>
			)}
		</section>
	);
}
