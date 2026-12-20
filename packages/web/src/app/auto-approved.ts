import type { ChannelKey } from "pi-roundtable";
import type { Sockets } from "./sockets.ts";
import type { AppSurface } from "./surface.ts";

/** Records and shows that yolo mode approved a held call in a room. */
export async function autoApproved(
	surface: AppSurface,
	sockets: Sockets,
	room: ChannelKey,
	tool: string,
	action: string,
): Promise<void> {
	await surface.publish({
		room,
		kind: "system",
		author: "Yolo mode",
		text: `Yolo mode approved: ${action}`,
	});
	sockets.deliver(
		{ type: "auto_approved", room, tool, action },
		{ owners: true },
	);
}
