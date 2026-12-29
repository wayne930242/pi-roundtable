import type { StandingRecurrence } from "pi-roundtable";
import type { CharacterSpec } from "pi-roundtable/characters";
import type { ArchivedSegment } from "./archived-history-types.ts";

export interface TaskRuleView {
	name: string;
	displayName: string;
	character?: CharacterSpec;
}

export interface TaskSessionView {
	conversationId: string;
	taskId: string;
	agent: string;
	createdAt: string;
	assignmentVersion: number;
	preview?: {
		text: string;
		at: string;
		count: number;
		fileName?: string;
		webhookName?: string;
	};
}

/** GET tasks/:taskId/campaigns and /closings. Repeat query with the opaque cursor.
 * Append /:conversationId instead to read one record independently of a page. */
export interface TaskCampaignView extends Omit<TaskSessionView, "preview"> {
	startedAt: string;
	title: string;
}

export interface TaskCampaignDetailView
	extends Omit<TaskCampaignView, "title"> {
	brief: {
		version: number;
		title: string;
		description: string;
		handoff: string;
	};
	opening: { role: "user" | "handoff"; text: string };
}

export interface TaskClosingView
	extends Omit<TaskSessionView, "createdAt" | "preview"> {
	closedAt: string;
	result: string;
	evidence: string;
	unfinished: readonly string[];
}

type Continuation =
	| { more: true; cursor: string }
	| { more: false; cursor?: never };
export type TaskCampaignsView = {
	campaigns: TaskCampaignView[];
} & Continuation;
export type TaskClosingsView = { closings: TaskClosingView[] } & Continuation;

export type TaskTodoActorView =
	| { kind: "owner" }
	| { kind: "coordinator" | "worker"; agent: string };

/** GET …/:id/assignments on a board or completed result, newest first.
 * Only the initial assignment (version 1) has no previous assignee. */
export interface TaskTodoAssignmentView {
	assignmentVersion: number;
	actor: TaskTodoActorView;
	previousAssignee: string | null;
	assignee: string;
	at: string;
}
export type TaskTodoAssignmentsView = {
	assignments: TaskTodoAssignmentView[];
} & Continuation;

/** GET tasks/:taskId/campaigns/:conversationId/todos or tasks/:taskId/todos
 * (standing). Repeat query and history=1 (campaign only) with the cursor.
 * Append /:id for a single item, including its recorded result. */
export type TaskTodoView = {
	id: string;
	title: string;
	assignee: string;
	version: number;
	assignmentVersion: number;
	threadId: string | null;
	commentCount?: number;
	createdBy: TaskTodoActorView | null;
	createdAt: string;
	progress:
		| { status: "pending" }
		| { status: "working" | "blocked"; text: string }
		| { status: "waiting"; who: string; what: string };
	dependencies: { id: string; satisfied: boolean }[];
	unmetDependencies: number;
} & (
	| { result: null; completedAt: null }
	| { result: string; completedAt: string }
);
export type TaskTodosView = {
	todos: TaskTodoView[];
	total?: number;
} & Continuation;

/** GET tasks/:taskId/completed-todos[/:id]. An isolated item turn need not
 * have a completion campaign. Its source is not a substitute. */
export type TaskCompletedTodoView = TaskTodoView & {
	result: string;
	completedAt: string;
	completedBy: string;
	sourceConversationId: string;
	sourceNumber: number;
	completionConversationId: string | null;
	completionNumber: number | null;
};
export type TaskCompletedTodosView = {
	todos: TaskCompletedTodoView[];
	total: number;
} & Continuation;

/** GET …/:id/discussion, newest first. POST the first comment to create the thread. */
export interface TaskTodoCommentView {
	id: string;
	threadId: string;
	agent: string | null;
	text: string;
	at: string;
}
export type TaskTodoDiscussionView = {
	threadId: string | null;
	comments: TaskTodoCommentView[];
} & Continuation;

/** POST to the exact campaign board, not the standing list or an inferred outing. */
export interface TaskTodoCreateInput {
	title: string;
	assignee: string;
	dependsOn?: string[];
}
export type TaskTodoAssignInput = Pick<TaskTodoView, "version" | "assignee">;
export interface TaskTodoCommentInput {
	assignmentVersion: number;
	text: string;
}
/** POST …/:id/start. Keep the UUID for …/:id/stop, even if the revision changes. */
export interface TaskTodoStartInput {
	version: number;
	requestId: string;
}
export type TaskTodoStopInput = Pick<TaskTodoStartInput, "requestId">;
export type TaskTodoTurnView = Pick<TaskTurnView, "status">;

/** GET tasks/:id/campaign-history: one dispatch-ordered snapshot. Repeat the query
 * and includeClosings=1 (when selected) with the opaque cursor. */
export interface CampaignRow extends TaskCampaignView {
	number: number;
	closed: boolean;
	preview: string;
	webhookName?: string;
}
export type CampaignHistoryView = {
	campaigns: CampaignRow[];
	total: number;
	matches: number;
} & Continuation;
export interface CampaignRecord extends CampaignRow {
	total: number;
	closing: TaskClosingView | null;
}
/** POST tasks/:id/campaign-history/:conversationId/followup or /again. */
export interface CampaignMessage extends TaskSessionInput {
	requestId: string;
	text: string;
}

export type TaskWorkSource =
	| (ArchivedSegment & { kind: "room" | "archive" })
	| { kind: "task"; taskId: string; conversationId: string };

/** Owner-only. Follow the link through its usual read API; its presence grants no access. */
export interface TaskWorkView {
	source?: TaskWorkSource;
	/** The confirmation, not evidence that a model ran. Read this session after an interruption. */
	initial?: TaskSessionInput & {
		conversationId: string;
		agent: string;
		document: string;
	};
}

/** The coordinator's look at a task or a standing request, until the owner has decided it. */
export interface TaskCheckView {
	id: string;
	/** Changes with every state. Send the one shown. */
	version: number;
	/** The standing request it is for, which is then confirmed or cancelled under …/standing/requests. */
	request?: string;
	/** The task was made with it and starts nobody before the owner confirmed it. */
	fresh: boolean;
	state: "checking" | "failed" | "reviewed";
	/** No coordinator was there, or its turn ended without findings. */
	failure?: "unavailable" | "unfinished";
	/** When the owner asked for a standing task to run. */
	schedules?: readonly StandingRecurrence[];
	/** Why the coordinator suggests another knight or other times than the owner chose. */
	reason?: string;
	/** Of a one-off task, on a read of that task alone. */
	review?: {
		agent: string;
		taskVersion: number;
		duplicateCheck: string;
		document: string;
		assignee?: string;
	};
}
/** POST tasks/:taskId/check/:id/cancel (a one-off, whose task is archived) or /retry. Both answer the task. */
export interface TaskCheckInput {
	version: number;
}
/** POST tasks/:taskId/check/:id/confirm. The task stays saved; POST …/start runs it. Sent again, it answers the task. */
export interface TaskCheckConfirmInput extends TaskCheckInput {
	taskVersion: number;
	title: string;
	document: string;
	assignee: string | null;
}

export interface TaskSummaryView {
	id: string;
	version: number;
	title: string;
	description: string;
	status: "open" | "completed" | "archived";
	standing?: true;
	/** An ordinary open task has one or more pending standing requests. */
	standingPending?: true;
	/** One of those requests is drafted and waits for the owner's decision, not for the coordinator. */
	standingDecision?: true;
	check?: TaskCheckView;
	/** When present, review description and assignee before the first manual start. */
	standingReview?: string;
	/** Standing tasks only. Null when no schedule remains due. */
	nextRun?: string | null;
	/** The task's own time zone, to tell `nextRun` in. */
	nextRunZone?: string;
	/** Authorized open standing rows only; absent on hosts without aggregate reads. */
	standingSummary?: {
		timeZone: string;
		scheduleCount: number;
		outstandingCount: number;
	};
	assignee: string | null;
	assignmentVersion: number;
	handoff: string;
	progress: string;
	work?: TaskWorkView;
	createdAt: string;
	updatedAt: string;
	sessions: TaskSessionView[];
}

export interface TasksView {
	/** Host supports numbered history and explicit follow-up and repeat messages. */
	campaigns?: true;
	/** Host supports owner-scoped standing requests, confirmation and timing controls. */
	standing?: true;
	/** The coordinator looks over each new task: it needs words, and starts nobody before `check` is confirmed. */
	checks?: true;
	/** Owner boards, single-item controls and completed record lookup. */
	todos?: true;
	/** Archived tasks and ended conversations can be deleted for good. */
	purge?: true;
	tasks: TaskSummaryView[];
	/** The only candidates for new assignments or starts, including on older clients. */
	rules: TaskRuleView[];
	/** Active knights for existing work. Omitted when identical to rules or on older hosts. */
	directory?: TaskRuleView[];
	/** GET tasks with limit or cursor only. Repeat query, status and previews on each page. */
	more?: boolean;
	cursor?: string;
}

type TaskFields = Pick<TaskSummaryView, "title" | "description" | "assignee">;
/** A selection proves where text was picked. Only the edited description becomes the document. */
export type TaskWorkInput =
	| { source?: TaskWorkSource; selection?: never }
	| {
			source: Extract<TaskWorkSource, ArchivedSegment>;
			selection: { message: number; text: string };
	  }
	| {
			source: Extract<TaskWorkSource, { kind: "task" }>;
			selection: { message: string; text: string };
	  };

export type TaskCreateInput = Partial<TaskFields> & {
	work?: TaskWorkInput;
	/** Asks for a standing task, only where the book has `checks` and `standing`. */
	schedules?: readonly StandingRecurrence[];
	/** A UUID of this request. Sent again, as after a lost answer, it returns the task it made and changes nothing of it. */
	requestId?: string;
};

/** A session can appear in history but can never be requested by a metadata write. */
export interface TaskUpdateInput {
	version: number;
	change:
		| { kind: "edit"; title: string; description: string }
		| { kind: "assign"; agent: string | null; handoff?: string }
		| { kind: "progress"; text: string }
		| { kind: "complete" }
		| { kind: "archive" }
		| { kind: "reopen" };
}

export interface TaskEventView {
	version: number;
	at: string;
	agent: string | null;
	change:
		| TaskUpdateInput["change"]
		| ({ kind: "create" } & TaskFields)
		| { kind: "newSession" };
}

export interface TaskDetailView extends TaskSummaryView {
	history: TaskEventView[];
}

/** POST tasks/:id/sessions allocates a link, not a turn. Use the returned version for /start or /send. */
export interface TaskSessionInput {
	version: number;
	assignmentVersion: number;
}

/** POST tasks/:id/start for a saved draft. Do not prepare a session or resend the document. */
export interface TaskDraftStartInput extends TaskSessionInput {
	requestId: string;
	/** Only on /start, after explicit approval of this revision's standingReview. */
	confirmStandingOnce?: string;
}

export interface TaskSessionReceipt {
	version: number;
	session: TaskSessionView;
}

/** The server supplies the handoff. A fresh UUID v4 identifies this submission, not its owner. */
export interface TaskStartInput extends TaskSessionInput {
	requestId?: string;
}

/** POST …/send for an open task, …/resume to reopen a closed task on the same conversation. */
export interface TaskSendInput extends TaskStartInput {
	text: string;
}

/** The revision admitted for this turn. Refetch history for replies and files, and the task for any progress. */
export interface TaskTurnView extends TaskSessionReceipt {
	status: "answered" | "stopped" | "failed";
	/** Only a stopped send or resume known not to have recorded its input. */
	unsaved?: true;
}

/** POST …/stop stays usable if another session or a progress note changed the task revision. */
export type TaskStopInput = Pick<
	TaskStartInput,
	"assignmentVersion" | "requestId"
>;
export interface TaskStopView {
	stopped: boolean;
}

/** GET …/history?after=<next>&limit=25 reads on from the oldest message; `latest=1`, then `before=<earlier>`,
 * reads back from the newest. A page is oldest first either way. Files download from …/files/:id under this same session. */
export interface TaskHistoryView {
	session: TaskSessionView;
	/** The knight is now a fixed entry and this link has no record of dispatch.
	 * A message left by a cancelled request alone does not count. */
	requiresReassignment?: true;
	/** This link requires an explicit campaign choice. The receipt has its own authorized route. */
	campaignClosed?: true;
	messages: {
		id: string;
		turnId: string;
		role: "user" | "handoff" | "assistant";
		text: string;
		at: string;
		files: { id: string; name: string; size: number }[];
	}[];
	next?: string;
	/** There are older messages than this page, read back, has. */
	earlier?: string;
}
