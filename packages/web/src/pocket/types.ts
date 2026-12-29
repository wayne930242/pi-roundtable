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
	| "check"
	| "nextRun"
	| "nextRunZone"
>;

export interface PocketNote {
	id: string;
	kind: "text" | "vault";
	vault: import("../vault/types.ts").VaultView | null;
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
	/** The knight whose change made this version; null when the person made it. */
	changedBy: string | null;
}

/** What a person writes on a note, and what a knight may change of it. */
export type PocketWords = Pick<
	PocketNote,
	"title" | "body" | "color" | "pinned"
>;

/** Something a knight did with a note. It holds no text of the note. */
export interface PocketAct {
	id: string;
	/** The note's id. */
	note: string;
	/** `show` put the note before the person and changed nothing. */
	kind: "create" | "edit" | "archive" | "restore" | "show";
	/** What an `edit` changed; empty for the other kinds. */
	fields: (keyof PocketWords)[];
	/** The knight's name. */
	agent: string;
	/** What started the turn when no person did: a schedule's title, or a webhook's or report's name. */
	caller: string | null;
	/** What `caller` names; null when a person's message started the turn. */
	cause?: "schedule" | "hook" | "report" | null;
	/** Where the turn ran: a web room's key, or `agenttask:` and a task's conversation. Null when the web shows no such place, as for a turn on Discord. */
	place: string | null;
	/** The chat surface a turn without a `place` ran on, such as `discord`. */
	surface?: string;
	/**
	 * For a turn in a task's conversation, the `turnId` its history keeps the turn's messages under:
	 * the knight's message of that turn is the answer the act belongs to.
	 */
	turnId?: string;
	at: string;
	/** The note's versions before and after it: 0 before a `create`, and twice the same for a `show`. */
	fromVersion: number;
	toVersion: number;
	/**
	 * The id of the room message the act's turn ended with; null when the turn ended and posted
	 * nothing. Absent while the turn runs, and where it is not known, as for an answer in a task's
	 * conversation, which is no message of a room.
	 */
	reply?: number | null;
	settled: PocketSettleInput["as"];
}

/**
 * GET pocket/acts, the newest first. `place=<key>` asks for those of a conversation, `place=main`
 * for those without a place, and `note=<id>` for those of a note; `limit` and `cursor` page them.
 */
export interface PocketActsPage {
	acts: PocketAct[];
	next: string | null;
}

/** GET pocket/acts/:id. What an `edit` changed, as it was and as the knight left it; null for the other kinds. */
export interface PocketActChange extends PocketAct {
	before: Partial<PocketWords> | null;
	after: Partial<PocketWords> | null;
}

/** POST pocket/acts/settle. `kept` and `undone` say what the person did about them; null only takes an `undone` back. */
export interface PocketSettleInput {
	ids: string[];
	as: "kept" | "undone" | null;
}
/** The named acts as they are now. */
export interface PocketSettled {
	acts: PocketAct[];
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
	/** The coordinator looks over a task made of a note before its knight can start. */
	checks?: true;
}
