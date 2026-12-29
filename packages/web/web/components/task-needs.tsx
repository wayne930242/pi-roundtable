import type { ReactNode } from "react";
import type { TaskStatusCardView } from "../../src/api-types.ts";
import { useSelector } from "../lib/app-store.ts";
import type { WaitingEntry } from "../lib/approval-index.ts";
import { useWaiting } from "../lib/approvals.ts";
import type { useBoard } from "../lib/board-state.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import type { PageState } from "../lib/page-state.ts";
import { matchesTarget, targetKey, targetOf } from "../lib/task-view.ts";
import type { TaskConversation } from "../lib/task-workspace.ts";
import { ExactApprovalCard } from "./cards-approval.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { StandingProposal } from "./standing-proposal.tsx";

type Board = ReturnType<typeof useBoard>;

function Need(props: {
	icon: IconName;
	title: string;
	text: string;
	children?: ReactNode;
}) {
	return (
		<section className="task-need need-card">
			<Icon name={props.icon} size={20} />
			<div>
				<strong>{props.title}</strong>
				<p>{props.text}</p>
				{props.children && <div className="need-row">{props.children}</div>}
			</div>
		</section>
	);
}

function Approval({ entry }: { entry: WaitingEntry }) {
	const { timeZone } = useConfig();
	const card = useSelector(
		(state) => state.approvals?.byRef.get(entry.id),
		entry.id,
	);
	return (
		card && (
			<section className="task-need">
				<ExactApprovalCard card={card} timeZone={timeZone} />
			</section>
		)
	);
}

/** Why the last turn ended without an answer, in plain words. */
const reasonOf = ({ failure }: TaskStatusCardView): string =>
	failure === "timeout"
		? t(
				"This turn reached its time limit, so nothing was answered. What you wrote is kept.",
			)
		: t(
				"This turn ended with an error, so nothing was answered. What you wrote is kept.",
			);

function Failed({
	board,
	state,
	chat,
	card,
	goOn,
}: {
	board: Board;
	state: PageState;
	chat: TaskConversation;
	card: TaskStatusCardView;
	goOn(): void;
}) {
	const { writes } = board;
	const { messages } = state.said ?? {};
	// What failed is the turn of the last message. An older one was answered, and is not asked for again.
	const last = messages?.at(-1);
	const busy = writes.busy.has(targetKey(chat));
	const again =
		last?.from === "you" && last.text.trim() && !chat.readOnly
			? () =>
					// A closed campaign takes a question about it, and no other message.
					void (state.said?.campaignClosed
						? writes.campaign(
								targetOf(chat),
								"followup",
								last.text,
								crypto.randomUUID(),
							)
						: writes.onSend({
								...targetOf(chat),
								kind: "send",
								text: last.text,
							}))
			: undefined;
	return (
		<Need icon="reset" title={t("Stopped by an error")} text={reasonOf(card)}>
			{again && (
				<button type="button" disabled={busy || !state.sure} onClick={again}>
					{t("Try again")}
				</button>
			)}
			<button type="button" className="secondary" onClick={goOn}>
				{t("Say something else")}
			</button>
		</Need>
	);
}

/** What only the person can do now stands after the last message, above the box to answer in. */
export function TaskNeeds({
	board,
	state,
	goOn,
}: {
	board: Board;
	state: PageState;
	/** Puts the caret in the box. */
	goOn(): void;
}) {
	const { chat, past, summary, view } = state;
	const { data, standing } = board;
	const waiting = useWaiting();
	const checking = useSelector((one) => one.approvals?.status === "checking");
	const approvals = waiting.filter(
		(entry) =>
			entry.kind === "approval" &&
			entry.approval.kind === "managed" &&
			entry.approval.origin.kind === "task" &&
			entry.approval.origin.conversationId === chat?.conversationId,
	);
	const card =
		chat &&
		data.cards.find(
			(one) => matchesTarget(one, chat) && one.agent === summaryAgent(state),
		);
	const open = summary.status === "open" && !past;
	const decides =
		standing &&
		!standing.failed &&
		(!!standing.state.notice ||
			!!standing.check ||
			!!standing.retryId ||
			summary.check?.state === "failed" ||
			standing.rows?.some((row) => row.review));
	return (
		<>
			{open && decides && (
				<section className="task-need">
					<StandingProposal model={standing} closed={!standing.retryId} />
				</section>
			)}
			{open &&
				approvals.map((entry) => <Approval key={entry.id} entry={entry} />)}
			{open &&
				chat?.state === "waiting" &&
				!approvals.length &&
				!checking &&
				state.said && (
					<Need
						icon="rooms"
						title={t("Waiting for your answer")}
						text={t("{name} asked something above. Answer it below.", {
							name: view.task.assignee?.name ?? t("Knight"),
						})}
					/>
				)}
			{open && chat?.state === "failed" && card && state.said && (
				<Failed
					board={board}
					state={state}
					chat={chat}
					card={card}
					goOn={goOn}
				/>
			)}
		</>
	);
}

/** The status cards name a knight by its id, not by the name it is shown with. */
const summaryAgent = ({ summary, chat }: PageState) =>
	summary.sessions.find((one) => one.conversationId === chat?.conversationId)
		?.agent;
