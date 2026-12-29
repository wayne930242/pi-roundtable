import type { TransactionSQL } from "bun";
import type { StandingRecurrence } from "../schedules/recurrence.ts";
import type { LedgerTask, TaskSummary } from "./ledger-tasks.ts";

/** Owner only. The coordinator's look at a requested task, for as long as the owner has not decided it. */
export interface TaskCheck {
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
}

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
