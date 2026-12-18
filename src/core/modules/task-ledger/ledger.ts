import type { TransactionSQL } from "bun";
import type { ReplyFile } from "../../domain/conversation.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type { Recurrence } from "../schedules/recurrence.ts";
import type { TaskRunLease, TaskStatusCard } from "./ledger-status.ts";

export { TaskLedgerError } from "./ledger-error.ts";
export type { TaskRunLease, TaskStatusCard } from "./ledger-status.ts";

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
	/** Owner only. Review this revision's description and assignee before the first manual start. */
	standingReview?: string;
	/** Owner only, for standing tasks. Null when no timing remains due. */
	nextRun?: Date | null;
	assignee: string | null;
	/** The version that began this assignment, even when the agent name repeats. */
	assignmentVersion: number;
	handoff: string;
	progress: string;
	/** Owner only. Source grants no access. Initial document pins the confirmed pre-start description. */
	work?: {
		source?: string;
		initial?: Omit<TaskSession, "taskId" | "createdAt"> & {
			version: number;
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

/** Scoped to the authenticated owner's team and principal. Every operation rechecks access. */
export interface TaskLedgerView {
	/** Pass work: {} for an editable draft. Only the owner can supply a source, after
	 * verifying access and any selected text. Recheck the source before showing its link. */
	create(
		input?: Partial<Pick<TaskSummary, "title" | "description" | "assignee">> & {
			work?: { source?: string };
		},
	): Promise<LedgerTask>;
	/** Owner confirms the saved description with a fresh UUID and withSubmission login
	 * checks. After interruption reread; continue work.initial if present, never restart. */
	startDraft(
		task: Pick<TaskSummary, "id" | "version" | "assignmentVersion">,
		request: {
			requestId: string;
			confirmStandingOnce?: string;
			checkSession?(tx: TransactionSQL): Promise<boolean>;
			recheck(): Promise<void>;
			veto(): boolean;
		},
	): Promise<{
		session: TaskSession;
		version: number;
		status: "answered" | "stopped" | "failed";
	}>;
	/** Confirm another draft outing after dispatch or standing confirmation. Never retry startDraft. */
	startNextCampaign?: TaskLedgerView["startDraft"];
	/** Owner message for a fresh outing from a closed campaign on the same assignment. */
	startCampaign?(
		task: Parameters<TaskLedgerView["startDraft"]>[0],
		request: Parameters<TaskLedgerView["startDraft"]>[1] & {
			from: string;
			text: string;
		},
	): ReturnType<TaskLedgerView["startDraft"]>;
	/** Owner only, no history. Recheck draft sources on the surface; started children are independent. */
	workScope?(
		taskId: string,
		conversationId?: string,
	): Promise<{ draftSource?: string } | undefined>;
	/** Managers only. Newest dispatch first. Repeat filters with the cursor. Match the
	 * agent, saved brief, opening and optionally closing. Numbers count admissions only. */
	listCampaignsPage?(
		filter: Parameters<NonNullable<TaskLedgerView["listClosingsPage"]>>[0] & {
			includeClosings?: boolean;
			conversationId?: string;
		},
	): Promise<
		{
			total: number;
			matches: number;
			campaigns: (TaskSession & {
				startedAt: Date;
				title: string;
				number: number;
				closed: boolean;
				preview: string;
			})[];
		} & ({ more: true; cursor: string } | { more: false; cursor?: never })
	>;
	/** Manager's exact main thread. No prepared, legacy or mismatched link. */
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
	/** Live assigned campaign only. Identical retries return the original; a different
	 * submission conflicts. Does not complete the task or end the turn. */
	closeCampaign?(record: {
		result: string;
		evidence: string;
		unfinished: readonly string[];
	}): Promise<
		Omit<TaskSession, "createdAt"> & {
			closedAt: Date;
			result: string;
			evidence: string;
			unfinished: readonly string[];
		}
	>;
	/** Managers or live campaign workers, including past closings. No transcript grant. */
	closing?(
		taskId: string,
		conversationId: string,
	): Promise<
		| Awaited<ReturnType<NonNullable<TaskLedgerView["closeCampaign"]>>>
		| undefined
	>;
	/** As closing. Newest first, 1–100 per page. Match only submitted fields literally.
	 * Repeat filters with cursor; refresh for new closings, expiry or host restart. */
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
	/** Owner only. Pin a task and check the surface login inside the ledger transaction.
	 * Changing a slot also requires the confirmation id and task revision shown. */
	ownerStanding?(guard: {
		taskId: string;
		schedule?: { id: string; taskVersion: number };
		checkSession(tx: TransactionSQL): Promise<boolean>;
		veto(): boolean;
	}): Pick<
		TaskLedgerView,
		| "requestStanding"
		| "dismissStanding"
		| "confirmStanding"
		| "standingSettings"
		| "standingSchedules"
		| "changeStandingSchedule"
		| "standingRequest"
		| "listStandingRequestsPage"
	>;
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
	/** Owner only. Pin one campaign (null for the standing board) for a request.
	 * Check login before calling, recheck after start reservation outside SQL, and
	 * veto synchronously at dispatch. checkSession may lock the surface's login row. */
	ownerTodos?(guard: {
		taskId: string;
		conversationId: string | null;
		recheck(): Promise<void>;
		checkSession(tx: TransactionSQL): Promise<boolean>;
		veto(): boolean;
	}): Pick<
		TaskLedgerView,
		| "todo"
		| "listTodosPage"
		| "listStandingTodosPage"
		| "todoDiscussionPage"
		| "createTodo"
		| "assignTodo"
		| "commentTodo"
		| "startTodo"
		| "stopTodo"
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
	/** Manager only. Reopen on the exact current assignment and definition. No new link or turn. */
	reopenSession(
		task: Pick<TaskSummary, "id" | "version">,
		conversationId: string,
	): Promise<LedgerTask>;
	/** For a manager to resume an open task on its current agent. Does not start a turn. */
	resolveSession(conversationId: string): Promise<TaskSession | undefined>;
	/** Managers only. Call once inside the conversation queue when the verified turn starts. */
	startRun(conversationId: string): Promise<TaskRunLease>;
	/** Managers only. All assignments, oldest placement first. A verified local exit may
	 * stop a turn during this read; listeners receive a hint after commit. */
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
