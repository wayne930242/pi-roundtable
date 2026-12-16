import type { RoomMessage } from "./room-types.ts";

/** A segment keeps its first non-divider message id even when a later start-over ends it. */
export interface ArchivedSegment {
	room: string;
	generation: string;
	segment: number;
}

interface ArchivedWork extends ArchivedSegment {
	/** The exact, independently readable source segment of a helper, active or archived. */
	parent?: ArchivedSegment;
}

export interface ArchivedHistoryEntry extends ArchivedWork {
	name: string;
	displayName: string;
	helper: boolean;
	readOnly: true;
	/** Newest matching message. Legacy `before` pages use this id without a snapshot. */
	message: number;
	at: string;
	preview: string;
}

/** GET archive/history?query=…&limit=… */
export interface ArchivedHistoryView {
	entries: ArchivedHistoryEntry[];
	more: boolean;
	/** For the next page, repeat the query with this opaque `cursor` instead of `before`. */
	cursor?: string;
}

/** GET archive/history/:room?generation=…&segment=… with at most one of message, before or after. */
export interface ArchivedMessagesView extends ArchivedWork {
	readOnly: true;
	messages: RoomMessage[];
	/** Older messages remain. */
	more: boolean;
	/** Newer messages remain. */
	newer: boolean;
}
