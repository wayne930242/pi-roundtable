import type { CharacterSpec } from "pi-roundtable/characters";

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
	preview?: { text: string; at: string; count: number; fileName?: string };
}

export interface TaskSummaryView {
	id: string;
	version: number;
	title: string;
	description: string;
	status: "open" | "completed" | "archived";
	assignee: string | null;
	assignmentVersion: number;
	handoff: string;
	progress: string;
	createdAt: string;
	updatedAt: string;
	sessions: TaskSessionView[];
}

export interface TasksView {
	tasks: TaskSummaryView[];
	rules: TaskRuleView[];
}

type TaskFields = Pick<TaskSummaryView, "title" | "description" | "assignee">;
export type TaskCreateInput = Partial<TaskFields>;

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

/** GET …/history?after=<next>&limit=25. Files download from …/files/:id under this same session. */
export interface TaskHistoryView {
	session: TaskSessionView;
	messages: {
		id: string;
		turnId: string;
		role: "user" | "handoff" | "assistant";
		text: string;
		at: string;
		files: { id: string; name: string; size: number }[];
	}[];
	next?: string;
}
