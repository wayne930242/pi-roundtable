import type { CharacterSpec } from "pi-roundtable/characters";
import type {
	TaskCheckView,
	TaskWorkSource,
	TaskWorkView,
} from "../../src/api-types.ts";
import type { TurnState } from "./task-words.ts";

export interface TaskTarget {
	taskId: string;
	assignmentVersion: number;
	conversationId: string;
}

export type TaskSelection = TaskTarget | { taskId: string } | null;

export interface TaskAgent {
	name: string;
	spec?: CharacterSpec;
}

export interface TaskConversation extends TaskTarget {
	agent: TaskAgent;
	title: string;
	state: TurnState;
	updated: string;
	preview: string;
	messageCount: number;
	invoked?: boolean;
	readOnly?: boolean;
	fileName?: string;
}

/** Index order and the formatted timestamps come from the host. Newest conversation first. */
export interface WorkspaceTask {
	id: string;
	version?: number;
	assignmentVersion: number;
	assignee: TaskAgent | null;
	fixedAssignee?: boolean;
	title: string;
	status: "open" | "completed" | "archived";
	standing?: true;
	standingPending?: boolean;
	check?: TaskCheckView;
	updated: string;
	description?: string;
	progress?: string;
	handoff?: string;
	source?: TaskWorkSource;
	work?: TaskWorkView;
	conversations: readonly TaskConversation[];
	events?: readonly { version: number; at: string; by: string; text: string }[];
}

export interface TaskMessage {
	id: string;
	from: "you" | "knight" | "handoff";
	files?: readonly { name: string; href: string; size?: number }[];
	text: string;
	at?: string;
	/** The turn it is of: its request and its answer have the same one. */
	turnId?: string;
}

/** Pass the target the response belongs to, not the target selected when it arrives. */
export type TaskHistory = TaskTarget &
	(
		| {
				messages: readonly TaskMessage[];
				campaignClosed?: true;
				requiresReassignment?: true;
		  }
		| { error: string }
	);

export type TaskAction =
	| { kind: "main" | "back" | "blank" }
	| { kind: "open"; selection: NonNullable<TaskSelection> }
	| { kind: "switch"; selection: TaskTarget }
	| {
			kind: "menu";
			taskId: string;
			anchor: HTMLButtonElement;
			promoted?: "complete" | "reopen" | "assign";
	  }
	| { kind: "stop"; target: TaskTarget }
	| {
			kind: "assign" | "start" | "new";
			target?: TaskTarget;
			taskId: string;
			assignmentVersion: number;
	  };

export interface TaskSend extends TaskTarget {
	kind: "send" | "resume";
	text: string;
}

/** A stopped turn with no saved input returns to editing, not failure or retry. */
export type TaskSendResult = boolean | "unsaved";

export interface TaskWorkspaceProps {
	mainLabel: string;
	viewer: "manager" | "assignee";
	tasks: readonly WorkspaceTask[];
	/** Null shows the index. Pass back the selection from open/switch for route navigation. */
	selection: TaskSelection | undefined;
	history?: TaskHistory;
	/** An unlinked draft moves only to the session the server actually allocated. */
	onFirst?(
		text: string,
		attach: (target: TaskTarget | Omit<TaskTarget, "conversationId">) => void,
	): Promise<TaskSendResult>;
	busy?: ReadonlySet<string>;
	onRetry?(): void;
	/** Optional ledger matches (including past revisions), in addition to local search. */
	search?: { query: string; taskIds: readonly string[] };
	onSearch?(query: string): void;
	onAction(action: TaskAction): void;
	/**
	 * Return `true` once the send is accepted. Returning `false` or rejecting marks the draft as failed.
	 * Return `"unsaved"` when the send was stopped before its text was saved; the draft returns to editing.
	 */
	onSend(action: TaskSend): TaskSendResult | Promise<TaskSendResult>;
}
