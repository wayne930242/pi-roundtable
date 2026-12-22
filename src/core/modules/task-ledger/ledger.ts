import type { TransactionSQL } from "bun";
import type { ReplyFile } from "../../domain/conversation.ts";
import type { StandingRecurrence } from "../schedules/recurrence.ts";
import type { TaskChange } from "./ledger-port.ts";
import type { TaskRunLease, TaskStatusCard } from "./ledger-status.ts";
import type { LedgerTask, TaskSession, TaskSummary } from "./ledger-tasks.ts";

export { TaskLedgerError } from "./ledger-error.ts";
export type { LedgerTask, TaskSession, TaskSummary } from "./ledger-tasks.ts";
/** Recheck the authenticated owner's team and principal on every operation. */ export interface TaskLedgerView {
	/** Draft: work: {}. After insert, checkSource receives the transaction and new task ID
	 * to pin owner-only sources or record a link. Returning false rolls back both. */ create(
		input?: Partial<Pick<TaskSummary, "title" | "description" | "assignee">> & {
			work?: { source?: string };
		},
		checkSource?: (tx: TransactionSQL, taskId?: string) => Promise<boolean>,
	): Promise<LedgerTask>;
	/** Owner confirms via fresh UUID and withSubmission login checks. After interruption reread; resume work.initial, never restart. */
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
	startNextCampaign?: (
		task: Parameters<TaskLedgerView["startDraft"]>[0],
		request: Parameters<TaskLedgerView["startDraft"]>[1] & {
			confirmStandingOnce?: never;
		},
	) => ReturnType<TaskLedgerView["startDraft"]>;
	/** Owner message for a fresh outing from a closed campaign on the same assignment. */
	startCampaign?(
		task: Parameters<TaskLedgerView["startDraft"]>[0],
		request: Parameters<NonNullable<TaskLedgerView["startNextCampaign"]>>[1] & {
			from: string;
			text: string;
		},
	): ReturnType<TaskLedgerView["startDraft"]>;
	/** Owner only, no history. Recheck draft sources on the surface; started children are independent. */
	workScope?(
		taskId: string,
		conversationId?: string,
	): Promise<{ draftSource?: string } | undefined>;
	/** Managers only. Newest dispatch first. Repeat filters with the cursor. Match the agent, saved brief, opening and optionally closing. Numbers count admissions only. Only owners see webhookName for verified openings without a closing. */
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
			} & { preview: string; webhookName?: string })[];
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
	/** Live assigned campaign only. Identical retries replay; changes conflict. Leaves task and turn open. */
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
	/** As closing. Newest first, 1–100 per page. Match submitted fields literally. Repeat filters with cursor; refresh for new closings, expiry or host restart. */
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
	/** Live assigned campaign only. Suggests without scheduling. Identical retries replay the receipt even after refusal. */
	proposeStanding?(input: {
		reason: string;
		suggestedSchedule: string;
		futureWork: string;
	}): Promise<{ id: string; taskId: string; conversationId: string }>;
	/** Owner only. Pin a task and check the surface login inside the ledger transaction. Changing a slot also requires the confirmation id and task revision shown. */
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
	/** Owner only. Use a fresh request UUID. An optional explicit campaign is the origin to protect from premature closing, never a choice of work to transfer. */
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
	/** Owner confirms displayed request/task revisions and one open campaign (null if none; a fully finished closed source also qualifies). Saves host-zone timing without dispatch. */
	confirmStanding?(input: {
		id: string;
		version: number;
		taskId: string;
		taskVersion: number;
		source: string | null;
		document: string;
		assignee: string;
		schedules: readonly StandingRecurrence[];
	}): ReturnType<NonNullable<TaskLedgerView["requestStanding"]>>;
	/** Owner only. Immutable confirmation, not a live schedule or permission to run. */
	standingSettings?(taskId: string): Promise<
		| (Parameters<NonNullable<TaskLedgerView["confirmStanding"]>>[0] & {
				timeZone: string;
				assignmentVersion: number;
		  })
		| undefined
	>;
	/** Owner only. Recheck surface sources before and after this batch. Counts nonremoved schedules and unfinished board members of open tasks. */
	ownerStandingRows?(guard: {
		taskIds: readonly string[];
		checkSession(tx: TransactionSQL): Promise<boolean>;
		veto(): boolean;
	}): Promise<
		{
			taskId: string;
			version: number;
			timeZone: string;
			nextRun: Date | null;
			scheduleCount: number;
			outstandingCount: number;
		}[]
	>;
	/** Owner only. Fixed zero-based slots. Only an admitted one-off gets its task campaign number, not a completion receipt. */
	standingSchedules?(taskId: string): Promise<
		{
			slot: number;
			recurrence: StandingRecurrence;
			timeZone: string;
			paused: boolean;
			nextRun: Date | null;
			campaignNumber?: number;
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
		| ({
				id: string;
				taskId: string;
				createdAt: Date;
				/** The coordinator's proposal, never a decision or a replacement for the origin. */
				review?: {
					agent: string;
					taskVersion: number;
					duplicateCheck: string;
					document: string;
					assignee?: string;
					schedules?: readonly StandingRecurrence[];
				};
		  } & (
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
					| { status: "pending"; version: 1 | 2; decidedAt: null }
					| {
							status: "refused" | "cancelled" | "confirmed";
							version: 2 | 3;
							decidedAt: Date;
					  }
				))
		| undefined
	>;
	/** Managers only, newest first. Search all three proposal fields literally. Repeat filters with cursor; refresh for new requests. */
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
	/** Owner pins one campaign (null for standing). Check login before calling and after reservation outside SQL. Veto synchronously at dispatch. checkSession may lock the login row. */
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
	> &
		Pick<
			ReturnType<NonNullable<TaskLedgerView["ownerCompletedTodos"]>>,
			"assignments"
		>;
	/** All completions with ownerTodos login checks. Item-only turns and older receipts may lack a completion campaign. */
	ownerCompletedTodos?(
		guard: Omit<
			Parameters<NonNullable<TaskLedgerView["ownerTodos"]>>[0],
			"conversationId"
		>,
	): {
		get(id: string): Promise<
			Extract<
				Awaited<ReturnType<NonNullable<TaskLedgerView["todo"]>>>,
				{ result: string }
			> & {
				taskId: string;
				completedBy: string;
				sourceConversationId: string;
				sourceNumber: number;
			} & (
					| { completionConversationId: string; completionNumber: number }
					| { completionConversationId: null; completionNumber: null }
				)
		>;
		/** Newest completion first. Repeat the literal title or result query on each page. */
		list(filter: { query?: string; limit: number; cursor?: string }): Promise<
			{
				total: number;
				todos: Awaited<
					ReturnType<
						ReturnType<
							NonNullable<TaskLedgerView["ownerCompletedTodos"]>
						>["get"]
					>
				>[];
			} & ({ more: true; cursor: string } | { more: false; cursor?: never })
		>;
		discussion: NonNullable<TaskLedgerView["todoDiscussionPage"]>;
		/** Owner only, newest first. Only version 1 identifies the creator. */
		assignments?(
			filter: Parameters<NonNullable<TaskLedgerView["todoDiscussionPage"]>>[0],
		): Promise<
			{
				assignments: {
					assignmentVersion: number;
					actor: NonNullable<
						Awaited<
							ReturnType<NonNullable<TaskLedgerView["todo"]>>
						>["createdBy"]
					>;
					previousAssignee: string | null;
					assignee: string;
					at: Date;
				}[];
			} & ({ more: true; cursor: string } | { more: false; cursor?: never })
		>;
	};
	/** Only managers and current assignees can read campaign todos. Dependencies name only visible items. */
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
			commentCount?: number;
			/** Guarded owner reads only. Null without a recorded creation. */
			createdBy?:
				| { kind: "owner" }
				| { kind: "coordinator" | "worker"; agent: string }
				| null;
			createdAt: Date;
		} & (
			| { result: null; completedAt: null }
			| { result: string; completedAt: Date }
		)
	>;
	/** Managers assign. Live campaign workers may register only themselves. Dependencies must already exist on this board. */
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
	/** Owner/coordinator: fresh UUID starts assignee without room or chat. Reply is not completion. Stop targets the exact request. */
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
	/** Newest unfinished items first; history includes finished and closed items. Repeat literal title and history filters with cursor. */
	listTodosPage?(filter: {
		conversationId: string;
		history?: boolean;
		query?: string;
		limit: number;
		cursor?: string;
	}): Promise<
		{
			todos: Awaited<ReturnType<NonNullable<TaskLedgerView["todo"]>>>[];
			total?: number;
		} & ({ more: true; cursor: string } | { more: false; cursor?: never })
	>;
	/** Managers only. Unfinished standing work even between campaigns. */
	listStandingTodosPage?(
		filter: Parameters<NonNullable<TaskLedgerView["listClosingsPage"]>>[0],
	): ReturnType<NonNullable<TaskLedgerView["listTodosPage"]>>;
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
	/** As list, 1–100 tasks per page. Repeat filters with cursor; refresh on edits, inserts, expiry or host restart. Never emulate with list. */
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
	/** Pass the revision seen. Workers may report progress only. Owner surfaces can lock login and source in the transaction and veto synchronously before commit. */ change(
		task: Pick<TaskSummary, "id" | "version">,
		change: TaskChange,
		guard?: { lock(tx: TransactionSQL): Promise<boolean>; veto(): boolean },
	): Promise<LedgerTask>;
	/** Manager only. Oldest first across archives and assignments. Pass next as after, or earlier as before. Messages of up to 1 MiB each. */
	history(
		conversationId: string,
		range?:
			| { limit?: number; after?: string; before?: never; latest?: never }
			| { limit?: number; before: string; after?: never; latest?: never }
			| { limit?: number; latest: true; after?: never; before?: never },
	): Promise<
		| {
				session: TaskSession;
				requiresReassignment?: true;
				messages: {
					id: string;
					turnId: string;
					role: "user" | "handoff" | "assistant";
					text: string;
					at: Date;
					files: { id: string; name: string; size: number }[];
				}[];
				next?: string;
				earlier?: string;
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
	/** Managers only. All assignments, oldest placement first. A verified local exit may stop a turn here; listeners get a post-commit hint. */
	statusCards(options?: { requests?: boolean }): Promise<TaskStatusCard[]>;
	/** Managers only. Local post-commit hints. Subscribe before reading, and reread on reconnect. */
	onStatusChange(listener: () => void): Promise<() => void>;
}
