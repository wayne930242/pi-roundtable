import { agentRoomKey } from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";

export type KnightHost = Pick<
	OwnerAppOptions,
	"agents" | "surface" | "registry" | "excluded"
>;
/** A knight as a Space names it, and how a person reads it. */
export interface SpaceKnight {
	id: string;
	name: string;
}

/**
 * The knights a Space may name: the Builder is told of these, a page shows the names of these, and a
 * button starts a task with one of these. They are the active ones an owner can talk to: no helper of
 * another one, none of a room apart, and none that only takes people in.
 */
export async function knightsOf({
	agents,
	surface,
	registry,
	excluded,
}: KnightHost): Promise<SpaceKnight[]> {
	const { directory } = agents;
	const knights: SpaceKnight[] = [];
	for (const { name, displayName, status, parent } of directory.agents()) {
		if (status !== "active" || parent !== undefined) continue;
		if (directory.isFixedEntry?.(name)) continue;
		const room = agentRoomKey(surface, name);
		if (registry.isHostRoom(room) || (await excluded?.(room))) continue;
		knights.push({ id: name, name: displayName });
	}
	return knights;
}
