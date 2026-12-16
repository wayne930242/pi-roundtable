import type { SQL } from "bun";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type { AgentServer } from "../plugin-api/services.ts";

type ReadSources = NonNullable<AgentServer["workSources"]>;
type Source = NonNullable<Awaited<ReturnType<ReadSources>>>["rooms"][number];

/** A room key has no team id. A name used in another team is not evidence of ownership. */
export function workSources(database: () => SQL, teamId: string): ReadSources {
	return async ({ ownerId, identity, agents, groups, checkSession }) => {
		if (
			!ownerId ||
			ownerId === SYSTEM_PRINCIPAL ||
			(identity !== null && (!identity?.provider || !identity.subject))
		)
			return undefined;
		const wanted = JSON.stringify([
			...agents.map((name) => ({ kind: "agent", name })),
			...groups.map((name) => ({ kind: "group", name })),
		]);
		return database().begin(
			"isolation level repeatable read, read only",
			async (sql) => {
				if (checkSession && !(await checkSession(sql))) return undefined;
				const [grant] = await sql`
				SELECT 1 FROM principals p JOIN principal_roles r ON r.principal_id = p.id AND r.role = 'owner'
				WHERE p.id = ${ownerId} AND p.disabled_at IS NULL
				AND ${
					identity === null
						? sql`true`
						: sql`EXISTS (SELECT 1 FROM principal_identities i WHERE i.principal_id = p.id
					AND i.provider = ${identity.provider} AND i.subject = ${identity.subject})`
				}`;
				if (!grant) return undefined;
				const rooms: Source[] = await sql`
				WITH wanted AS (SELECT DISTINCT kind, name FROM jsonb_to_recordset(${wanted}::text::jsonb) AS w(kind text, name text)),
				definitions AS (
					SELECT w.kind, a.name, a.display_name, a.parent, a.origin, a.created_at
					FROM wanted w JOIN agents a ON w.kind='agent' AND w.name=a.name
					WHERE a.guild_id=${teamId} AND a.status='active'
					AND NOT EXISTS (SELECT 1 FROM agents b WHERE b.name=a.name AND b.guild_id<>a.guild_id)
					UNION ALL
					SELECT w.kind, g.name, g.display_name, NULL, NULL, g.created_at
					FROM wanted w JOIN agent_groups g ON w.kind='group' AND w.name=g.name
					WHERE g.guild_id=${teamId} AND g.status='active'
					AND NOT EXISTS (SELECT 1 FROM agent_groups b WHERE b.name=g.name AND b.guild_id<>g.guild_id)
				)
				SELECT kind, name, display_name AS "displayName", parent, origin,
					to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
					extract(epoch FROM created_at)::text AS generation FROM definitions`;
				return { teamId, rooms };
			},
		);
	};
}
