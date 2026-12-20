import { isDeepStrictEqual } from "node:util";
import { isHelper } from "../agents/agent-rules.ts";
import { definitionNameLock } from "../agents/agent-statements.ts";
import type { AgentServerTeam } from "../agents/agent-team.ts";
import { forTaskToolTurn } from "../agents/task-tool-scope.ts";
import type { TeamPlaces } from "../agents/team-places.ts";
import type { AgentDirectory, AgentServer } from "../plugin-api/services.ts";

/** A room name is neither a session nor a seat. Use the turn builder's places and
 * selection, and lock the stored definitions against edits and namesake inserts. */
export function approvalSeat(
	team: AgentServerTeam,
	store: AgentDirectory,
	places: TeamPlaces,
): NonNullable<AgentServer["approvalSeat"]> {
	return async (tx, call) => {
		const { agent: scope, channel, session } = call;
		if (
			!scope ||
			scope.task ||
			scope.session !== session ||
			!places.roomSurfaceOf(channel)
		)
			return;
		const agent = store.agent(scope.name);
		const group =
			scope.group === undefined ? undefined : store.group(scope.group);
		if (!agent || isHelper(agent) || (scope.group !== undefined && !group))
			return;
		const current = () => {
			if (
				store.agent(agent.name) !== agent ||
				agent.status !== "active" ||
				isHelper(agent)
			)
				return false;
			if (
				group &&
				(store.group(group.name) !== group ||
					group.status !== "active" ||
					!group.members.includes(agent.name))
			)
				return false;
			const actual = group
				? places.groupScope(agent, group, channel)
				: places.scopeOf(agent, channel);
			return (
				(group
					? places.groupOf(channel) === group
					: places.agentOf(channel) === agent) &&
				isDeepStrictEqual(scope, actual) &&
				isDeepStrictEqual(
					call.selection,
					forTaskToolTurn(
						team.selection(actual),
						actual,
						channel,
						call,
						!call.occasion,
					),
				)
			);
		};
		if (!current()) return;
		const id = team.teamId;
		await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended(${definitionNameLock("agent", agent.name)},0))`;
		const [a] =
			await tx`SELECT to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS birth, a.xmin::text AS revision
			FROM agents a WHERE a.guild_id=${id} AND a.name=${agent.name} AND a.status='active' AND a.parent IS NULL
			AND a.prompt=${agent.prompt} AND a.model IS NOT DISTINCT FROM ${agent.model ?? null}
			AND a.thinking IS NOT DISTINCT FROM ${agent.thinking ?? null}
			AND NOT EXISTS (SELECT 1 FROM agents b WHERE b.name=a.name AND b.guild_id<>a.guild_id) FOR SHARE OF a`;
		if (!a || !current()) return;
		const version = [id, a.birth, a.revision];
		let roomCreatedAt: string = a.birth;
		if (group) {
			await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended(${definitionNameLock("group", group.name)},0))`;
			const [g] =
				await tx`SELECT to_char(g.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS birth, g.xmin::text AS revision
				FROM agent_groups g WHERE g.guild_id=${id} AND g.name=${group.name} AND g.status='active'
				AND g.members=${group.members.join(",")} AND g.host=${group.host}
				AND NOT EXISTS (SELECT 1 FROM agent_groups b WHERE b.name=g.name AND b.guild_id<>g.guild_id) FOR SHARE OF g`;
			if (!g || !current()) return;
			version.push(g.birth, g.revision);
			roomCreatedAt = g.birth;
		}
		return { generation: JSON.stringify(version), roomCreatedAt, current };
	};
}
