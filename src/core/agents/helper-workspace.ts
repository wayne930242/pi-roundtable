import type { AgentTurnScope } from "../domain/ports.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import type { AgentDirectory } from "../plugin-api/services.ts";
import { isHelper } from "./agent-rules.ts";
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
	places: Pick<TeamPlaces, "agentOf" | "groupOf" | "scopeOf" | "groupScope">,
	scope: AgentTurnScope,
): ChannelKey {
	const helper = store.agent(scope.name);
	if (!helper || !isHelper(helper) || helper.origin === undefined)
		return scope.home;
	const parent = store.agent(helper.parent as string);
	if (parent?.status !== "active") return scope.home;
	const origin = helper.origin as ChannelKey;
	const group = places.groupOf(origin);
	const owner = places.agentOf(origin) ?? group ?? parent;
	if (owner.status !== "active") return scope.home;
	return group
		? places.groupScope(parent, group, origin).home
		: places.scopeOf(parent, origin).home;
}
