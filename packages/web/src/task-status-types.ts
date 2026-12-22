import type { CharacterSpec } from "pi-roundtable/characters";

/** One owner's task conversation as shown in the coordinator chat. Times use the server's ISO clock. */
export interface TaskStatusCardView {
	conversationId: string;
	/** Only this snapshot's submission, independent of display revision. */
	requestId?: string;
	taskId: string;
	agent: string;
	agentDisplayName?: string;
	/** One-based position in this task, counting unstarted sessions too. */
	conversationNumber?: number;
	assignmentVersion: number;
	status:
		| "running"
		| "using-tool"
		| "writing"
		| "waiting"
		| "blocked"
		| "idle"
		| "stopped"
		| "done"
		| "archived"
		| "reassigned";
	/** Why a `blocked` turn ended, where the host can tell; absent for any other error. */
	failure?: "timeout";
	revision: number;
	updatedAt: string;
	/** Only a new placement changes where the card stands among the messages. */
	placedAt: string;
	placement: number;
	readOnly: boolean;
	title: string;
	/** A request to make the task a standing one is open, and with a decision it waits for the owner. */
	standingPending?: true;
	standingDecision?: true;
	/** Standing tasks only: when the task goes out next, null when no schedule remains due. */
	nextRun?: string | null;
	/** The task's own time zone, to tell `nextRun` in. */
	nextRunZone?: string;
	detail?: string;
	character?: CharacterSpec;
}

/** GET api/tasks/status is a complete snapshot, not a list of changes. */
export interface TaskStatusView {
	cards: TaskStatusCardView[];
}
