import type { TaskLedgerView } from "./ledger.ts";
import type { TaskStatusCard } from "./ledger-status.ts";

/** Which part of a conversation to read: onward from the oldest message, or back from the newest. */
export type TaskHistoryRange = NonNullable<
	Parameters<TaskLedgerView["history"]>[1]
>;

/** Messages oldest first, whichever way they are read. */
export type TaskHistoryPage = NonNullable<
	Awaited<ReturnType<TaskLedgerView["history"]>>
>;

/** Why a turn ended without an answer. */
export type TaskFailure = NonNullable<TaskStatusCard["failure"]>;
