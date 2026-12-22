import type { TaskSummaryView } from "../../src/api-types.ts";
import { useWaiting } from "./approvals.ts";
import type { useBoard } from "./board-state.ts";
import { waitingPlaces, waitsIn } from "./column-rows.ts";
import { useConfig } from "./config.ts";
import { translate as t } from "./messages.ts";
import { workspaceTasks } from "./task-board-model.ts";
import { useChoice } from "./task-choice.ts";
import {
	allowsNewConversation,
	canStart,
	matchesTarget,
	requiresWorkStart,
	steadyLabel,
	type TaskView,
	taskView,
} from "./task-view.ts";
import { askOf, askWords, standingWords } from "./task-words.ts";
import type {
	TaskConversation,
	TaskHistory,
	WorkspaceTask,
} from "./task-workspace.ts";

/** The one step the head of a task's page offers, by how the task stands. */
export type PageAct =
	| "stop"
	| "assign"
	| "start"
	| "campaign"
	| "complete"
	| "reopen";

type Read = Extract<TaskHistory, { messages: unknown }>;

/** What a task's page draws, from what the board has read so far. */
export interface PageState {
	summary: TaskSummaryView;
	view: TaskView;
	/** The task itself was read, not only its row of the list: from then on it can be changed. */
	sure: boolean;
	/** The open conversation, of this assignment or an earlier one. */
	chat: TaskConversation | undefined;
	/** The open conversation is of an assignment before this one. */
	past: boolean;
	/** What was read of the open conversation. */
	said: Read | undefined;
	/** A handoff that was written and never sent: its document stands where the conversation will. */
	draft: boolean;
	/** The assignment cannot go on; another knight has to take it. */
	stranded: boolean;
	/** Its knight works in the open conversation now. */
	running: boolean;
	/** The next campaign of a standing task, or a handoff never sent, can be started by hand. */
	campaign: boolean;
	note: string;
	act: PageAct | undefined;
	canOpen: boolean;
}

/** Its handoff was written and never sent. */
export const unsent = ({
	work,
}: {
	work?: { initial?: unknown } | undefined;
}): boolean => !!work && !work.initial;

/** An unsent handoff names its knight itself, and is looked at before the first start. */
const startsCampaigns = (task: WorkspaceTask): boolean =>
	unsent(task) ||
	(!!task.standing &&
		!!task.assignee &&
		!task.fixedAssignee &&
		(!!task.work || canStart(task)));

function stepOf({
	view,
	chat,
	past,
	said,
	draft,
	stranded,
	running,
	campaign,
}: Omit<PageState, "act" | "note" | "canOpen">): PageAct | undefined {
	const { task } = view;
	// A message to a finished task works before the task is open again.
	if (running) return "stop";
	if (task.status !== "open") return "reopen";
	// What the task needs next is not of a conversation of an assignment before this one.
	if (past) return;
	// The document has the way to start it at its foot, beside what it would send.
	if (draft) return;
	if (campaign) return task.standing ? "campaign" : "start";
	if (!task.assignee || stranded) return "assign";
	// A fixed entry takes no work, and a campaign would go to it.
	if (task.standing) return task.fixedAssignee ? "assign" : undefined;
	const empty = said
		? !said.messages.length && !said.campaignClosed
		: chat?.invoked === false;
	if ((!chat || empty) && !requiresWorkStart(task))
		return canStart(task) ? "start" : undefined;
	return "complete";
}

/** The knight's name and how the task stands, as its row in the column says it. */
function noteOf(
	{
		summary,
		view,
		chat,
		past,
	}: Pick<PageState, "summary" | "view" | "chat" | "past">,
	approval: boolean,
	zone: string,
): string {
	const { task } = view;
	// Of several conversations the head speaks of the open one.
	const own =
		!past && (task.status === "open" || chat?.state === "working")
			? chat?.state
			: undefined;
	const state =
		own === undefined || (own === "paused" && !view.invoked) ? view.state : own;
	const ask =
		task.status === "open"
			? askOf({ state, approval, decision: summary.standingDecision })
			: undefined;
	const words = ask
		? askWords(ask)
		: task.status === "open" && state !== "working" && task.standing
			? standingWords(summary, zone)
			: state !== "working" && task.standingPending
				? t("Standing request pending")
				: steadyLabel(state);
	return [task.assignee?.name, words].filter(Boolean).join(" · ");
}

export function usePageState(
	board: ReturnType<typeof useBoard>,
): PageState | undefined {
	const { timeZone } = useConfig();
	const { data, writes, memory } = board;
	const { book, glance: summary, task, history } = data;
	const waiting = useWaiting();
	useChoice(memory?.board, task, data.talk ? data.session : undefined);
	if (!book || !summary) return;
	const [workspace] = workspaceTasks(
		{ ...book, tasks: [summary] },
		data.cards,
		data.detail,
		timeZone,
		writes.busy,
		history,
		true,
	);
	if (!workspace) return;
	const view = taskView(workspace, "manager");
	const open = (data.talk && data.session) ?? data.present;
	const chat =
		open &&
		[...view.current, ...view.previous].find((one) => matchesTarget(one, open));
	// A link the task does not own opens nothing, and never another conversation instead.
	if (open && !chat) return;
	const past = !!chat && !view.current.includes(chat);
	const said =
		chat && history && "messages" in history && matchesTarget(chat, history)
			? history
			: undefined;
	const editable = workspace.status === "open";
	const draft = editable && unsent(workspace) && !chat;
	const running = !!chat && !past && !chat.readOnly && chat.state === "working";
	const stranded =
		editable &&
		!running &&
		!past &&
		(!!said?.requiresReassignment ||
			(!!workspace.fixedAssignee &&
				(said ? !said.messages.length : !chat || chat.invoked === false))) &&
		!unsent(workspace);
	const parts = {
		summary,
		view,
		sure: !!task,
		chat,
		past,
		said,
		draft,
		stranded,
		running,
		campaign: editable && !draft && startsCampaigns(workspace),
	};
	const approval = chat
		? waitsIn(waiting, chat.conversationId)
		: waitingPlaces(waiting).tasks.has(summary.id);
	return {
		...parts,
		note: noteOf(parts, approval, timeZone),
		act: stepOf(parts),
		canOpen:
			!!task &&
			editable &&
			!workspace.fixedAssignee &&
			view.current.length > 0 &&
			!past &&
			!requiresWorkStart(workspace) &&
			(!chat || allowsNewConversation(chat, history)),
	};
}
