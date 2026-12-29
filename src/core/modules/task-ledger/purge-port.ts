import type { TransactionSQL } from "bun";
import type { ChannelKey } from "../../domain/sessions.ts";
import type { TaskSummary } from "./ledger-tasks.ts";

/** Owner only, and absent on a host that cannot remove a conversation's files. */
export interface OwnerPurgeView {
	/**
	 * Deletes one archived task for good: its record, conversations, webhooks and schedules in one
	 * transaction, then the files of its conversations. "not-found" when it is gone, "transition"
	 * when it is not archived, "conflict" when the version moved, or `busy` when something of it runs or waits.
	 */
	purge?(
		task: Pick<TaskSummary, "id" | "version">,
		guard: {
			/** Check the login on this transaction, after the task is locked. */
			checkSession(tx: TransactionSQL): Promise<boolean>;
			veto(): boolean;
			/**
			 * Delete what the surface keeps of the task, on the same transaction. False when something of
			 * it still waits there. The ids are those the ledger read under the task lock, never a
			 * caller's text; `channels` are the same conversations as other tables name them.
			 */
			erase(
				tx: TransactionSQL,
				task: {
					team: string;
					owner: string;
					taskId: string;
					conversations: string[];
					channels: ChannelKey[];
				},
			): Promise<boolean>;
		},
	): Promise<void>;
	/**
	 * Takes these exact sources off every task made from one, on the transaction that deletes the
	 * sources: a task keeps the text it was given and stays readable. The team's tasks when no
	 * owner is named, since owners share the rooms a task can come from.
	 */
	detachSources?(
		tx: TransactionSQL,
		book: { team: string; owner?: string },
		sources: readonly string[],
	): Promise<void>;
}

/** What is about to go. */
export type ErasedTask = Parameters<
	Parameters<NonNullable<OwnerPurgeView["purge"]>>[1]["erase"]
>[1];
