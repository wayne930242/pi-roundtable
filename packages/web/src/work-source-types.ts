import type { ArchivedSegment } from "./archived-history-types.ts";
import type { RoomKind, RoomMessage } from "./room-types.ts";
import type { ScheduleView } from "./session-types.ts";

/** Only a current, writable conversation receives schedule reports. */
export type WorkSchedule = Pick<
	ScheduleView,
	"id" | "title" | "recurrence" | "nextRun"
>;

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

/** GET tasks/sources?query=…&limit=… */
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
