import type { RefusalCode } from "../api-types.ts";
import type { Answerer } from "./desk.ts";
import type { SocketRouteOptions } from "./socket-options.ts";
import type { AppSocket } from "./sockets.ts";

/** The agent rooms are the owners'. */
export async function stopRoom(
	rooms: SocketRouteOptions["rooms"],
	conversations: SocketRouteOptions["conversations"],
	who: Answerer,
	key: string,
	connection: AppSocket,
): Promise<RefusalCode | undefined> {
	if (who.tier !== "owner") return "forbidden";
	const room = await rooms.resolve(key);
	if (connection.relinked) return;
	if (!room || room.readOnly) return "unknown_room";
	conversations.stop(room.key);
}
