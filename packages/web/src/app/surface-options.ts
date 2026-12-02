import type { ChannelKey, ChatSurface, Logger } from "pi-roundtable";
import type { OwnerDesk } from "./desk.ts";
import type { FileBinding, FileDir } from "./files.ts";
import type { RoomLog } from "./room-log.ts";
import type { Audience, Sockets } from "./sockets.ts";
import type { WebThreads } from "./threads.ts";
import type { Uploads } from "./uploads.ts";

/** What the app's surface is built from (`AppSurface`). */
export interface AppSurfaceOptions {
	/** The key prefix of the rooms, such as `app`. */
	surface: string;
	sockets: Sockets;
	desk: OwnerDesk;
	log: RoomLog;
	/** Where the files agents attach to replies are kept. */
	files: FileDir;
	uploads: Uploads;
	threads: Pick<WebThreads, "open" | "close">;
	/** Whether a room can host a thread: an agent's or group's room that exists. */
	canHost(parent: ChannelKey): Promise<boolean>;
	/** Who has a room's frames: the owners' sockets for an agent room, a host room's readers for a host room. */
	audienceOf(room: string): Audience;
	/** Whether the room is a host's (its frames are the `host_*` ones). */
	isHostRoom(room: string): boolean;
	/** What binds a file an agent attaches in a host room, so its readers are served it. */
	fileBinding?(room: string): FileBinding | undefined;
	/** Tells the sockets the room list differs, once changes settle. */
	changed(): void;
	/**
	 * Hears of an agent's reply in a room that no message from a page started, such as a
	 * schedule's, a report's or a late answer's. Never throws into the turn.
	 */
	unprompted?(room: ChannelKey, author: string, text: string): void;
	/** Called when a room's activity changes, so the presence table can follow. */
	activity?(): void;
	/** What was said in a host room since the assistant last posted; the host rooms' reader. */
	channelContext?: ChatSurface["channelContext"];
	/** The clock, in milliseconds; default `Date.now`. */
	now?: () => number;
	logger: Logger;
}
