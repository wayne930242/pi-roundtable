import type { ReplyFile } from "../../domain/conversation.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type { Recurrence } from "../schedules/recurrence.ts";

/** A link into the runtime, never a transcript or a grant to open one. */
export interface TaskSession {
	conversationId: string;
	taskId: string;
	agent: string;
	createdAt: Date;
	assignmentVersion: number;
}

export interface TaskSummary {
	id: string;
	version: number;
	title: string;
	description: string;
	status: "open" | "completed" | "archived";
	/** Managers only. The board survives the last scheduled run. */
	standing?: true;
	/** Owner only, for standing tasks. Null when no timing remains due. */
	nextRun?: Date | null;
	assignee: string | null;
	/** The version that began this assignment, even when the agent name repeats. */
	assignmentVersion: number;
	handoff: string;
	progress: string;
	/** Owner only. A source is an opaque locator, never authority to read it. The initial
	 * document is the exact description confirmed at the given pre-start revision. */
	work?: {
		source?: string;
		initial?: {
			version: number;
			assignmentVersion: number;
			agent: string;
			conversationId: string;
			document: string;
		};
	};
	createdAt: Date;
	updatedAt: Date;
	/** Oldest first. Only managers see earlier assignments or requested message previews. */
	sessions: readonly (TaskSession & {
		preview?: { text: string; at: Date; count: number; fileName?: string };
	})[];
}

export type TaskChange =
	| { kind: "edit"; title: string; description: string }
	| { kind: "assign"; agent: string | null; handoff?: string }
	| { kind: "progress"; text: string }
	| { kind: "newSession" }
	| { kind: "complete" }
	| { kind: "archive" }
	| { kind: "reopen" };

export interface LedgerTask extends TaskSummary {
	/** Managers see every revision; a worker sees only its current progress notes. Null agent means owner. */
	history: readonly {
		version: number;
		at: Date;
		agent: string | null;
		change:
			| TaskChange
			| ({ kind: "create" } & Pick<
					TaskSummary,
					"title" | "description" | "assignee"
			  >);
	}[];
}

export class TaskLedgerError extends Error {
	override name = "TaskLedgerError";
	constructor(
		readonly code:
			| "denied"
			| "not-found"
			| "conflict"
			| "invalid"
			| "transition",
	) {
		super(`Task ledger: ${code}`);
	}
}

/** A single turn. Number events at their source, starting at one, before any asynchronous delivery.
 * False means a stale sequence, closed lease or revoked assignment. No free text crosses this seam. */
export interface TaskRunLease {
	update(
		sequence: number,
		status: "running" | "using-tool" | "writing" | "waiting" | "blocked",
	): Promise<boolean>;
	/** Close this turn, not the task. Only a ledger change can complete a task. */
	finish(
		sequence: number,
		status: "idle" | "stopped" | "waiting" | "blocked",
	): Promise<boolean>;
}

/** Key by conversationId, reconcile by revision, and interleave with chat by placedAt then placement. */
export interface TaskStatusCard {
	conversationId: string;
	/** Only on request: a non-authorizing Stop target for this snapshot, never the lease. */
	requestId?: string;
	taskId: string;
	agent: string;
	assignmentVersion: number;
	status:
		| Parameters<TaskRunLease["update"]>[1]
		| Parameters<TaskRunLease["finish"]>[1]
		| "done"
		| "archived"
		| "reassigned";
	revision: number;
	updatedAt: Date;
	placedAt: Date;
	placement: number;
	/** A hint, not a grant. Resolve the session again before opening it. */
	readOnly: boolean;
}

/** Scoped to the authenticated owner's team and principal. Every operation rechecks access. */
export interface TaskLedgerView {
	/** Pass work: {} for an editable draft. Only the owner can supply a source, after
	 * verifying access and any selected text. Recheck the source before showing its link. */
	create(
		input?: Partial<Pick<TaskSummary, "title" | "description" | "assignee">> & {
			work?: { source?: string };
		},
	): Promise<LedgerTask>;
	/** Owner only. Confirm the saved description, not a client-supplied copy. Use a fresh
	 * request UUID and the same login checks as withSubmission. After interruption read
	 * the task again: if work.initial exists, continue that conversation; never restart. */
	startDraft(
		task: Pick<TaskSummary, "id" | "version" | "assignmentVersion">,
		request: {
			requestId: string;
			recheck(): Promise<void>;
			veto(): boolean;
		},
	): Promise<{
		session: TaskSession;
		version: number;
		status: "answered" | "stopped" | "failed";
	}>;
	/** Owner only, when campaigns are enabled. Explicitly confirm another outing on the
	 * original draft assignment after its first dispatch or a standing confirmation.
	 * Never a retry of startDraft. */
	startNextCampaign?: TaskLedgerView["startDraft"];
	/** Owner only. Check a task or exact session link without loading history. A draft
	 * source must still be authorized by its surface; a started child is independent. */
	workScope?(
		taskId: string,
		conversationId?: string,
	): Promise<{ draftSource?: string } | undefined>;
	/** Managers only. Newest dispatch first; match the agent, saved brief and opening
	 * literally. Repeat task and query with the cursor. Refresh for later admissions. */
	listCampaignsPage?(
		filter: Parameters<NonNullable<TaskLedgerView["listClosingsPage"]>>[0],
	): Promise<
		{
			campaigns: (TaskSession & { startedAt: Date; title: string })[];
		} & ({ more: true; cursor: string } | { more: false; cursor?: never })
	>;
	/** Managers only. The conversation is the campaign's main thread. No result for
	 * a prepared or legacy link, or for a different task when taskId is supplied. */
	campaign?(
		conversationId: string,
		taskId?: string,
	): Promise<
		| (TaskSession & {
				startedAt: Date;
				opening: { turnId: string; role: "user" | "handoff"; text: string };
				brief: Pick<
					TaskSummary,
					"version" | "title" | "description" | "handoff"
				>;
		  })
		| undefined
	>;
	/** Only inside the assigned worker's live campaign turn. Submit all three fields
	 * together (empty list for no unfinished work). Identical retries return the original;
	 * a different submission conflicts. Does not complete the task or end the turn. */
	closeCampaign?(record: {
		result: string;
		evidence: string;
		unfinished: readonly string[];
	}): Promise<
		Pick<
			TaskSession,
			"taskId" | "conversationId" | "agent" | "assignmentVersion"
		> & {
			closedAt: Date;
			result: string;
			evidence: string;
			unfinished: readonly string[];
		}
	>;
	/** Managers or the task's live campaign worker. Includes previous assignments;
	 * the conversation ID is a locator, never permission to read the transcript. */
	closing?(
		taskId: string,
		conversationId: string,
	): Promise<
		| Awaited<ReturnType<NonNullable<TaskLedgerView["closeCampaign"]>>>
		| undefined
	>;
	/** Same scope as closing. Newest first, 1–100 per page. Search only the three
	 * submitted fields, literally. Repeat task and query with the opaque cursor;
	 * refresh to include later closings, after expiry or after host restart. */
	listClosingsPage?(filter: {
		taskId: string;
		query?: string;
		limit: number;
		cursor?: string;
	}): Promise<
		{
			closings: Awaited<
				ReturnType<NonNullable<TaskLedgerView["closeCampaign"]>>
			>[];
		} & ({ more: true; cursor: string } | { more: false; cursor?: never })
	>;
	/** A live assigned campaign may suggest standing work, not authorize it. Identical
	 * retries return only this receipt, even after a refusal. No schedule is created. */
	proposeStanding?(input: {
		reason: string;
		suggestedSchedule: string;
		futureWork: string;
	}): Promise<{ id: string; taskId: string; conversationId: string }>;
	/** Owner only. Use a fresh request UUID. An optional explicit campaign is the
	 * origin to protect from premature closing, never a choice of work to transfer. */
	requestStanding?(input: {
		taskId: string;
		requestId: string;
		conversationId?: string;
	}): Promise<
		NonNullable<
			Awaited<ReturnType<NonNullable<TaskLedgerView["standingRequest"]>>>
		>
	>;
	/** Owner only. Replay the same decision at the original revision. No work is closed. */
	dismissStanding?(
		request: { id: string; version: number },
		decision: "refuse" | "cancel",
	): ReturnType<NonNullable<TaskLedgerView["requestStanding"]>>;
	/** Owner only. Confirm the request and task revisions shown. Pick one actual open
	 * campaign, or null if none is open. A source closed after finishing all work
	 * is also valid. Save timing in the host zone; this operation never dispatches. */
	confirmStanding?(input: {
		id: string;
		version: number;
		taskId: string;
		taskVersion: number;
		source: string | null;
		document: string;
		assignee: string;
		schedules: readonly Recurrence[];
	}): ReturnType<NonNullable<TaskLedgerView["requestStanding"]>>;
	/** Owner only. Immutable confirmation, not a live schedule or permission to run. */
	standingSettings?(taskId: string): Promise<
		| (Parameters<NonNullable<TaskLedgerView["confirmStanding"]>>[0] & {
				timeZone: string;
		  })
		| undefined
	>;
	/** Owner only. Stable zero-based slots in the confirmation. A spent or
	 * paused timing has no next run. Removed slots do not reappear on retry. */
	standingSchedules?(taskId: string): Promise<
		{
			slot: number;
			recurrence: Recurrence;
			timeZone: string;
			paused: boolean;
			nextRun: Date | null;
		}[]
	>;
	/** Owner only. Does not stop an already dispatched campaign. */
	changeStandingSchedule?(
		taskId: string,
		slot: number,
		action: "pause" | "remove",
	): Promise<void>;
	/** Managers only. An owner request without an origin names no campaign. */
	standingRequest?(id: string): Promise<
		| ({ id: string; taskId: string; createdAt: Date } & (
				| {
						agent: null;
						conversationId: string | null;
						reason: null;
						suggestedSchedule: null;
						futureWork: null;
				  }
				| ({ agent: string; conversationId: string } & Parameters<
						NonNullable<TaskLedgerView["proposeStanding"]>
				  >[0])
		  ) &
				(
					| { status: "pending"; version: 1; decidedAt: null }
					| {
							status: "refused" | "cancelled" | "confirmed";
							version: 2;
							decidedAt: Date;
					  }
				))
		| undefined
	>;
	/** Managers only, newest first. Literal search of the three proposal fields.
	 * Repeat filters with the cursor; refresh to include newer requests. */
	listStandingRequestsPage?(filter: {
		taskId?: string;
		query?: string;
		limit: number;
		cursor?: string;
	}): Promise<
		{
			requests: Awaited<
				ReturnType<NonNullable<TaskLedgerView["requestStanding"]>>
			>[];
		} & ({ more: true; cursor: string } | { more: false; cursor?: never })
	>;
	/** Campaign todos are not tasks or messages. Only managers and the current item
	 * assignee can read one. Dependencies name only other visible items. */
	todo?(id: string): Promise<
		{
			id: string;
			version: number;
			title: string;
			assignee: string;
			assignmentVersion: number;
			progress:
				| { status: "pending" }
				| { status: "working" | "blocked"; text: string }
				| { status: "waiting"; who: string; what: string };
			dependencies: { id: string; satisfied: boolean }[];
			unmetDependencies: number;
			threadId: string | null;
			createdAt: Date;
		} & (
			| { result: null; completedAt: null }
			| { result: string; completedAt: Date }
		)
	>;
	/** Managers assign. A live campaign worker can register only itself. Dependencies
	 * must already exist on this board, so a new edge cannot form a cycle. */
	createTodo?(input: {
		conversationId: string;
		title: string;
		assignee: string;
		dependsOn?: readonly string[];
	}): ReturnType<NonNullable<TaskLedgerView["todo"]>>;
	assignTodo?(
		item: { id: string; version: number },
		assignee: string,
	): ReturnType<NonNullable<TaskLedgerView["todo"]>>;
	reportTodo?(
		item: { id: string; version: number },
		progress: Awaited<
			ReturnType<NonNullable<TaskLedgerView["todo"]>>
		>["progress"],
	): ReturnType<NonNullable<TaskLedgerView["todo"]>>;
	/** Only an owner or coordinator can start the assigned agent from an item.
	 * Use a fresh request UUID. No room or task conversation is opened, and a
	 * reply is not a completion. Stop addresses just this item's exact request. */
	startTodo?(
		item: { id: string; version: number },
		requestId: string,
	): Promise<"answered" | "stopped" | "failed">;
	stopTodo?(id: string, requestId: string): Promise<boolean>;
	/** Only the live assignee. Retry with the original revision and result. */
	completeTodo?(
		item: { id: string; version: number },
		result: string,
	): ReturnType<NonNullable<TaskLedgerView["todo"]>>;
	/** Unfinished items in this open campaign, newest first. Set history to include
	 * finished and closed items. Literal title search. Repeat filters with the cursor. */
	listTodosPage?(filter: {
		conversationId: string;
		history?: boolean;
		query?: string;
		limit: number;
		cursor?: string;
	}): Promise<
		{
			todos: Awaited<ReturnType<NonNullable<TaskLedgerView["todo"]>>>[];
		} & ({ more: true; cursor: string } | { more: false; cursor?: never })
	>;
	/** Managers only. Unfinished standing work even between campaigns. */
	listStandingTodosPage?(filter: {
		taskId: string;
		query?: string;
		limit: number;
		cursor?: string;
	}): ReturnType<NonNullable<TaskLedgerView["listTodosPage"]>>;
	/** Only the first comment creates a thread. Comments do not change the work revision. */
	commentTodo?(
		item: { id: string; assignmentVersion: number },
		text: string,
	): Promise<{
		threadId: string;
		id: string;
		agent: string | null;
		text: string;
		at: Date;
	}>;
	todoDiscussionPage?(filter: {
		id: string;
		limit: number;
		cursor?: string;
	}): Promise<
		{
			threadId: string | null;
			comments: Awaited<
				ReturnType<NonNullable<TaskLedgerView["commentTodo"]>>
			>[];
		} & ({ more: true; cursor: string } | { more: false; cursor?: never })
	>;
	/** A currently assigned session may file an unassigned follow-up. The receipt grants no access. */
	defer(input: { title: string; description?: string }): Promise<string>;
	/** Literal search includes past progress, completed and archived tasks unless filtered. Managers also search messages and file names. */
	list(filter?: {
		query?: string;
		status?: TaskSummary["status"];
		/** Include the first 160 characters of each conversation's last message for managers. */
		previews?: boolean;
	}): Promise<TaskSummary[]>;
	/** Same matches and ordering as list, in pages of 1–100 tasks. Repeat the filters with
	 * the opaque cursor. Refresh for new or edited tasks, or on expiry or host restart.
	 * Older hosts only support list; do not use it to emulate paging. */
	listPage?(
		filter: NonNullable<Parameters<TaskLedgerView["list"]>[0]> & {
			limit: number;
			cursor?: string;
		},
	): Promise<
		{ tasks: TaskSummary[] } & (
			| { more: true; cursor: string }
			| { more: false; cursor?: never }
		)
	>;
	get(id: string): Promise<LedgerTask | undefined>;
	/** Pass the revision the caller saw. Only progress is available to a non-coordinator agent. */
	change(
		task: Pick<TaskSummary, "id" | "version">,
		change: TaskChange,
	): Promise<LedgerTask>;
	/** Manager only. Oldest first, including archived and previous assignments. Pass next as after.
	 * Returns up to 25 messages by default (limit 1–50). A visible message can be up to 1 MiB. */
	history(
		conversationId: string,
		page?: { after?: string; limit?: number },
	): Promise<
		| {
				session: TaskSession;
				messages: {
					id: string;
					turnId: string;
					role: "user" | "handoff" | "assistant";
					text: string;
					at: Date;
					files: { id: string; name: string; size: number }[];
				}[];
				next?: string;
		  }
		| undefined
	>;
	/** Manager only. Use the file id on a message from this conversation, never its name. */
	historyFile(
		conversationId: string,
		fileId: string,
	): Promise<ReplyFile | undefined>;
	/** Manager only. Reopen a closed task only if this exact conversation still belongs to its
	 * current assignment and agent definition. No new link or turn. */
	reopenSession(
		task: Pick<TaskSummary, "id" | "version">,
		conversationId: string,
	): Promise<LedgerTask>;
	/** For a manager to resume an open task on its current agent. Does not start a turn. */
	resolveSession(conversationId: string): Promise<TaskSession | undefined>;
	/** Managers only. Call once inside the conversation queue when the verified turn starts. */
	startRun(conversationId: string): Promise<TaskRunLease>;
	/** Managers only. The entire snapshot, oldest placement first, including previous assignments.
	 * A read can stop an active turn after verifying that its local process exited.
	 * Listeners receive a hint after that change commits. */
	statusCards(options?: { requests?: boolean }): Promise<TaskStatusCard[]>;
	/** Managers only. Local post-commit hints. Subscribe before reading, and reread on reconnect. */
	onStatusChange(listener: () => void): Promise<() => void>;
}

export interface TaskLedger {
	/** Pass the signed-in owner's server-resolved speaker, never a tool's speaker. When
	 * authenticated by a linked account, pin that identity through the final turn decision. */
	forOwner(speaker: Speaker & { identity?: IdentityRef }): TaskLedgerView;
	/** Pass the actual host turn, not tool arguments. An agentless turn has no ledger access. */
	forTurn(
		turn: Pick<ToolTurn, "speaker" | "channel" | "agent">,
	): TaskLedgerView;
}
