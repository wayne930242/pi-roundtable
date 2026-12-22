import type { TaskSummaryView } from "../task-api-types.ts";

export type PocketTask = Pick<
	TaskSummaryView,
	| "id"
	| "title"
	| "status"
	| "assignee"
	| "progress"
	| "standingPending"
	| "standingDecision"
	| "nextRun"
	| "nextRunZone"
>;

export interface PocketNote {
	id: string;
	version: number;
	title: string;
	body: string;
	color: "vellum" | "sage" | "sky" | "rose" | "stone";
	pinned: boolean;
	archivedAt: string | null;
	createdAt: string;
	updatedAt: string;
	tasks: PocketTask[];
	/** The one knight invited to read this note while it is open; its name. */
	knight: string | null;
	/** The knight's model is reading the note now. */
	looking: boolean;
	/** This host has no such model as the knight's, so it cannot read the note now. */
	unable: boolean;
	suggestions: PocketSuggestion[];
}

/** A change the knight proposes; the note stays as it is until the person takes it. */
export interface PocketSuggestion {
	id: string;
	/** The paragraph's index; paragraphs are split on "\n". */
	at: number;
	/** That paragraph exactly. */
	before: string;
	after: string;
	reason: string;
}

/** PUT pocket/:id/knight. */
export interface PocketKnightInput {
	agent: string;
}

/**
 * POST pocket/:id/look, when a page opens the note, when typing rests, and with `open: false` when
 * it closes. `page` is the `page` of this page's `ready` frame: the note counts as open until that
 * socket closes, though not while the page has said for a few seconds that it is out of view. Look
 * again after a reconnect, and send a close that failed again.
 */
export interface PocketLookInput {
	version: number;
	open: boolean;
	page?: string;
}

/** POST pocket/:id/task. Only the supplied description is shared with the task. */
export interface PocketTaskInput {
	requestId: string;
	title: string;
	assignee: string | null;
	description?: string;
}
export interface PocketTaskReceipt {
	note: PocketNote;
	task: PocketTask;
}

/** POST pocket/from-task. The first save copies the title and description; retries return the existing note. */
export interface PocketFromTaskInput {
	requestId: string;
	taskId: string;
}

export interface PocketPage {
	notes: PocketNote[];
	next: string | null;
}
