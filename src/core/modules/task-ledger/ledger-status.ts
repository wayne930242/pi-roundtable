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
		failure?: TaskFailure,
	): Promise<boolean>;
}

/** Why a turn ended without an answer, where the host can tell. A category, never the error's own words. */
export type TaskFailure = "timeout";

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
	/** Of a `blocked` card only; absent for any other error. */
	failure?: TaskFailure;
	revision: number;
	updatedAt: Date;
	placedAt: Date;
	placement: number;
	/** A hint, not a grant. Resolve the session again before opening it. */
	readOnly: boolean;
}
