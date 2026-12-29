import type { TransactionSQL } from "bun";
import type { StandingRecurrence } from "../schedules/recurrence.ts";
import type { LedgerTask, TaskSummary } from "./ledger-tasks.ts";

/** The coordinator's look at a requested task. */
export type TaskCheck = NonNullable<TaskSummary["check"]>;

/** What makes a task, and what an owner decides about its check. */
export interface TaskChecksView {
	/** Draft: work: {}. After insert, checkSource receives the transaction and new task ID
	 * to pin owner-only sources or record a link. Returning false rolls back both.
	 * On a host with `reviewNewTasks` an owner's task is always a draft with a check, and needs words;
	 * `schedules` then asks for a standing task. Another host refuses `schedules`. */
	create(
		input?: Partial<Pick<TaskSummary, "title" | "description" | "assignee">> & {
			work?: { source?: string };
			schedules?: readonly StandingRecurrence[];
		},
		checkSource?: (tx: TransactionSQL, taskId?: string) => Promise<boolean>,
	): Promise<LedgerTask>;
	/** Owner only. The coordinator looks over each task the owner makes. */
	reviewsNewTasks?: true;
	/** Owner only. Pin a task and check the surface login inside the ledger transaction. None of these starts work. */
	ownerCheck?(guard: {
		taskId: string;
		checkSession(tx: TransactionSQL): Promise<boolean>;
		veto(): boolean;
	}): {
		/** A one-off's findings, as the owner edited them. It stays a saved draft; `startDraft` runs it. */
		confirm(input: {
			id: string;
			version: number;
			taskVersion: number;
			title: string;
			document: string;
			assignee: string | null;
		}): Promise<LedgerTask>;
		/** Drops a one-off request and archives its task. */
		cancel(input: { id: string; version: number }): Promise<LedgerTask>;
		/** Has the coordinator look again after a failed check, also of a standing request. */
		retry(input: { id: string; version: number }): Promise<LedgerTask>;
	};
}
