import type { TaskSession } from "./ledger.ts";

/** Which part of a conversation to read: onward from the oldest message, or back from the newest. */
export type TaskHistoryRange = {
	/** 1–50 messages, 25 unless told. */
	limit?: number;
} & (
	| { after?: string; before?: never; latest?: never }
	| { before: string; after?: never; latest?: never }
	| { latest: true; after?: never; before?: never }
);

/** Messages oldest first, whichever way they are read. */
export interface TaskHistoryPage {
	session: TaskSession;
	requiresReassignment?: true;
	messages: {
		id: string;
		turnId: string;
		role: "user" | "handoff" | "assistant";
		text: string;
		at: Date;
		files: { id: string; name: string; size: number }[];
	}[];
	/** Pass it as `after`: there are newer messages than a page read onward has. */
	next?: string;
	/** Pass it as `before`: there are older messages than a page read back has. */
	earlier?: string;
}
