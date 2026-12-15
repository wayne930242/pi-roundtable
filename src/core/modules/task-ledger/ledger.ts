import type { ReplyFile } from "../../domain/conversation.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";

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
	assignee: string | null;
	/** The version that began this assignment, even when the agent name repeats. */
	assignmentVersion: number;
	handoff: string;
	progress: string;
	createdAt: Date;
	updatedAt: Date;
	/** Oldest first. Only managers see earlier assignments. */
	sessions: readonly TaskSession[];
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

/** Scoped to the authenticated owner's team and principal. Every operation rechecks access. */
export interface TaskLedgerView {
	create(
		input?: Partial<Pick<TaskSummary, "title" | "description" | "assignee">>,
	): Promise<LedgerTask>;
	/** Literal search includes past progress and archived tasks. Managers also search messages and file names. */
	list(filter?: {
		query?: string;
		status?: TaskSummary["status"];
	}): Promise<TaskSummary[]>;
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
	/** For a manager to resume an open task on its current agent. Does not start a turn. */
	resolveSession(conversationId: string): Promise<TaskSession | undefined>;
}

export interface TaskLedger {
	/** Pass the signed-in owner's server-resolved speaker, never a tool's speaker. */
	forOwner(speaker: Speaker): TaskLedgerView;
	/** Pass the actual host turn, not tool arguments. An agentless turn has no ledger access. */
	forTurn(
		turn: Pick<ToolTurn, "speaker" | "channel" | "agent">,
	): TaskLedgerView;
}
