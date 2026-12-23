import type { ChannelKey } from "../domain/sessions.ts";
import type { InboundMessage } from "./channels.ts";

/**
 * Which inbound messages an observer hears. Every field narrows; an empty filter hears every
 * message in a channel some claim owns, in a server or workspace, never in a direct conversation
 * and never in the rooms of a surface that hosts agent rooms (`agentRooms`), which are one
 * person's or one team's. A filter that names that surface in `surface` hears them.
 */
export interface ObserveFilter {
	/**
	 * Only this surface's channels, by its key prefix, such as "discord". Naming a surface that
	 * hosts agent rooms is how an observer opts in to hearing those rooms; without it they are
	 * left out.
	 */
	surface?: string;
	/** Only this server or workspace, in the surface's own id. */
	space?: string;
	/** Only these channels. */
	channels?: readonly ChannelKey[];
	/**
	 * Also hear direct conversations. Off by default: a direct message is private to its two
	 * sides, and an observer that sees it must be one the people there would expect.
	 */
	includeDirect?: boolean;
}

/** Hears a message; a return is not read, and a throw or rejection is logged and isolated. */
export type MessageObserver = (
	message: Readonly<InboundMessage>,
) => Promise<void> | void;
