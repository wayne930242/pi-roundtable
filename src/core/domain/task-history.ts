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
	role: "user" | "handoff";
	text: string;
}

type Writer = (
	request: QueuedTaskRequest,
) => Promise<(result: TurnResult) => Promise<void>>;

// Only the original, authenticated ledger view carries this capability. Neither the public
// resolver contract nor a copy of its fields lets a plugin inject messages into history.
const writers = new WeakMap<object, Writer>();

export function bindTaskHistory(manager: object, write: Writer): void {
	writers.set(manager, write);
}

export function taskHistoryWriter(manager: object): Writer | undefined {
	return writers.get(manager);
}
