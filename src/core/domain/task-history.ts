import type { TransactionSQL } from "bun";
import type { TurnResult } from "./conversation.ts";
import type { ChannelKey } from "./sessions.ts";

/** Called inside the task queue, with the checked session and the speaker who owns this turn. */
export interface QueuedTaskRequest {
	principalId: string;
	channel: ChannelKey;
	session: {
		taskId: string;
		conversationId: string;
		agent: string;
		/** A custom resolver may omit it. The ledger requires an exact match. */
		assignmentVersion?: number;
	};
	turnId: string;
	requireUnclosed?: true;
	/** Check a draft's source on the input transaction, never on a later reply. */
	checkDraft?(tx: TransactionSQL): Promise<boolean>;
	/** Last synchronous veto before committing input under the assignment lock. */
	validate?(version: number): void;
	role: "user" | "handoff";
	text: string;
}

/** A recorded reply and its successful terminal state commit together. */
export interface TaskSettlement {
	lease: object;
	sequence: number;
	status: "idle" | "waiting";
}

export type CommitTaskReply = (
	result: TurnResult,
	settlement?: TaskSettlement,
) => Promise<void>;

type Writer = (request: QueuedTaskRequest) => Promise<CommitTaskReply>;

// The host CLI and the project's ledger can load separate copies of this module in one
// realm. Share only the weak identity lookup, never a current manager or a default writer.
// No writer is exposed on the public resolver, even if all its descriptors are copied.
const key = Symbol.for("pi-roundtable.task-history.writers.v1");
const realm: typeof globalThis & { [key]?: WeakMap<object, Writer> } =
	globalThis;
const writers = realm[key] ?? new WeakMap<object, Writer>();
if (!realm[key]) Object.defineProperty(realm, key, { value: writers });

export function bindTaskHistory(manager: object, write: Writer): void {
	writers.set(manager, write);
}

export function taskHistoryWriter(manager: object): Writer | undefined {
	return writers.get(manager);
}
