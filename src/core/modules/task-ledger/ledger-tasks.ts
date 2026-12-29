import type { StandingRecurrence } from "../schedules/recurrence.ts";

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
	/** Owner only. An open, ordinary task has at least one undecided request. */
	standingPending?: true;
	/** Owner only. The coordinator has drafted at least one of those requests, so the owner can decide it. */
	standingDecision?: true;
	/** Owner only. Review this revision's description and assignee before the first manual start. */
	standingReview?: string;
	/** Owner only. A branch with an admitted campaign but no manual opening no longer depends on its source. */
	admittedBranch?: true;
	/** Owner only, for standing tasks. Null when no timing remains due. */
	nextRun?: Date | null;
	/** The time zone its schedules are kept in, beside a next run. */
	nextRunZone?: string;
	/** Owner only, on an open task. The coordinator's look at it, for as long as the owner has not decided it. */
	check?: {
		id: string;
		/** Changes whenever the state does. Retry, confirm or cancel at the version shown. */
		version: number;
		/** The standing request the check is for; without one the check is of a one-off task. */
		request?: string;
		/** The task was made with this check: it starts nobody before the owner confirmed it. */
		fresh: boolean;
		/** The coordinator still looks, could not finish, or left its findings for the owner. */
		state: "checking" | "failed" | "reviewed";
		/** There was no coordinator to ask, or its turn ended without findings. */
		failure?: "unavailable" | "unfinished";
		/** When the owner asked for it to run. */
		schedules?: readonly StandingRecurrence[];
		/** Why the coordinator suggests another knight or other times than the owner chose. */
		reason?: string;
		/** On a single one-off task only. A standing request has its findings itself. */
		review?: {
			agent: string;
			taskVersion: number;
			duplicateCheck: string;
			document: string;
			assignee?: string;
		};
	};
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
		preview?: {
			text: string;
			at: Date;
			count: number;
			fileName?: string;
			/** Owner only. The first webhook in the delivered batch. */
			webhookName?: string;
		};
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
