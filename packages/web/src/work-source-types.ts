import type { ArchivedSegment } from "./archived-history-types.ts";
import type { RoomKind, RoomMessage } from "./room-types.ts";
import type { ScheduleView } from "./session-types.ts";

/** Only the current destination in a room receives schedule reports. */
export type WorkSchedule = Pick<
	ScheduleView,
	"id" | "title" | "recurrence" | "nextRun" | "paused"
>;

/** A scheduled room awaiting its first message, not a segment or a write target. */
export interface WorkReceiver {
	room: string;
	generation: string;
	kind: "agent" | "group";
	name: string;
	displayName: string;
	helper: boolean;
	readOnly: true;
	schedules: WorkSchedule[];
}

/** GET tasks/receivers?query=…&limit=…; repeat the query with the returned cursor.
 * Refresh alongside tasks/sources: the first message replaces the receiver with a segment. */
export interface WorkReceiversView {
	entries: WorkReceiver[];
	more: boolean;
	cursor?: string;
}

/** Shared owner rooms. An archived agent is never a source here. */
export interface WorkSource extends ArchivedSegment {
	kind: RoomKind;
	name: string;
	displayName: string;
	helper: boolean;
	/** An explicit origin with an identifiable, readable conversation at creation. */
	parent?: ArchivedSegment;
	closed?: true;
	dismissed?: true;
	current: boolean;
	readOnly: boolean;
	schedules: WorkSchedule[];
	/** Zero-based position in the visible pins. Other layout metadata also belongs to the room. */
	pin?: number;
	folder?: { id: string; name: string };
	hidden?: true;
	unread: number;
}

export interface WorkSourceEntry extends WorkSource {
	/** Newest hit. Legacy `before` pages use this id without a snapshot. */
	message: number;
	preview: string;
	at: string;
}

/** POST tasks/sources/:room/resume. Send only this exact page's identity and the owner's text. */
export interface WorkResumeInput {
	generation: string;
	segment: number;
	text: string;
}

/** Accepted, not necessarily answered. Read the exact source again for the message and reply. */
export interface WorkResumeReceipt extends ArchivedSegment {
	message: number;
}

/** GET tasks/sources?query=…&limit=…. With `current=1` only the segment each open room
 * continues now: no earlier segments, and no closed or dismissed threads. */
export interface WorkSourcesView {
	entries: WorkSourceEntry[];
	more: boolean;
	/** For the next page, repeat the query with this opaque `cursor` instead of `before`. */
	cursor?: string;
}

/** GET tasks/sources/:room?generation=…&segment=… with at most one of message, before or after. */
export interface WorkMessagesView extends WorkSource {
	messages: RoomMessage[];
	more: boolean;
	newer: boolean;
}
