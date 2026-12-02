import type { SurfacePort } from "../contract/surface.ts";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import type { AgentDirectory } from "../plugin-api/services.ts";
import { isHelper } from "./agent-rules.ts";
import { roomOf } from "./team-keys.ts";
import type { TeamPlaces } from "./team-places.ts";

/**
 * The home whose runner workspace an agent's turns work in (`AgentSessions.runnerHome`). A temp
 * knight shares its parent's workspace, as it shares the workspace on the host: in every one of
 * its conversations it works in the home its parent's turn had in the conversation that made it
 * (the parent's own home there, a group's room included), so it sees and changes the files that
 * turn left. Once that origin is gone (the agent or group whose conversation it is, else the
 * parent, is archived or deleted), or the parent is, the temp knight works in its own home, as
 * every other agent does in its own.
 */
export function runnerHomeOf(
	store: Pick<AgentDirectory, "agent">,
	places: Pick<TeamPlaces, "ownerKind" | "groupOf" | "scopeOf" | "groupScope">,
	scope: AgentTurnScope,
): ChannelKey {
	const helper = store.agent(scope.name);
	if (!helper || !isHelper(helper) || helper.origin === undefined)
		return scope.home;
	const parent = store.agent(helper.parent as string);
	if (parent?.status !== "active") return scope.home;
	const origin = helper.origin as ChannelKey;
	// Gone when no active agent or group owns the place: archived (a stored place keeps its row),
	// deleted, or the place itself removed.
	if (places.ownerKind(origin) === undefined) return scope.home;
	const group = places.groupOf(origin);
	return group
		? places.groupScope(parent, group, origin).home
		: places.scopeOf(parent, origin).home;
}

/**
 * Whether only the owners reach an agent's conversation (`AgentSessions.ownersOnly`), so its turns
 * keep the host's shell on a host with a runner: the agent's own room on a surface that declares
 * its rooms the owners' alone (`ChatSurface.agentRoomsOwnersOnly`, as the web app does). A room of
 * any other surface, or of one `surfaces` does not know, is not. A temp knight's own room too,
 * unless the conversation it was made in, while that is there, is not its parent's room: made in a
 * group's place or a Discord channel, it works for the people there. Not a Discord channel or its
 * threads, whose readers and writers are the server's to say, nor a group's room or seats, a room
 * of several.
 */
export function ownersOnlyConversation(
	store: Pick<AgentDirectory, "agent">,
	places: Pick<
		TeamPlaces,
		"rooms" | "ownerKind" | "groupOf" | "scopeOf" | "groupScope"
	>,
	surfaces: Pick<SurfacePort, "of"> | undefined,
	scope: AgentTurnScope,
): boolean {
	const rooms = places
		.rooms()
		.filter(
			(surface) => surfaces?.of(`${surface}:`)?.agentRoomsOwnersOnly === true,
		);
	const ownRoom = (key: ChannelKey, name: string) => {
		const room = roomOf(key, rooms);
		return room?.kind === "agent" && room.name === name;
	};
	if (!ownRoom(scope.session, scope.name)) return false;
	const helper = store.agent(scope.name);
	if (!helper || !isHelper(helper) || helper.origin === undefined) return true;
	// Where it works while its origin is there (`runnerHomeOf`); its own room once that is gone.
	if (runnerHomeOf(store, places, scope) === scope.home) return true;
	return ownRoom(helper.origin as ChannelKey, helper.parent as string);
}
