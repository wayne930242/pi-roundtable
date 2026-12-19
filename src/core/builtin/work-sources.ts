import type { SQL } from "bun";
import { definitionNameLock } from "../agents/agent-statements.ts";
import { lockOwner } from "../identity/owner-lock.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type { AgentServer } from "../plugin-api/services.ts";

type ReadSources = NonNullable<AgentServer["workSources"]>;
type Source = NonNullable<Awaited<ReturnType<ReadSources>>>["rooms"][number];

/** A source can disappear while the caller waits for its task lock or a
 * verifier, or be replaced without changing the name. */
export function lockWorkSource(
	teamId: string,
): NonNullable<AgentServer["lockWorkSource"]> {
	return async (tx, { ownerId, identity, definition }) => {
		if (
			!ownerId ||
			ownerId === SYSTEM_PRINCIPAL ||
			(!identity && definition?.status === "archived") ||
			!(await lockOwner(tx, ownerId, identity ?? undefined))
		)
			return false;
		if (!definition) return true;
		const { kind, name, createdAt, status } = definition;
		// FOR SHARE cannot lock an absent namesake. Take the name first, then
		// check in a fresh statement so a writer we waited for is visible.
		await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended(${definitionNameLock(kind, name)}, 0))`;
		const table = kind === "agent" ? tx`agents` : tx`agent_groups`;
		const [source] = await tx`SELECT 1 FROM ${table} a
			WHERE a.guild_id=${teamId} AND a.name=${name} AND a.status=${status}
			AND a.created_at=${createdAt}::timestamptz
			AND NOT EXISTS (SELECT 1 FROM ${table} b WHERE b.name=a.name AND b.guild_id<>a.guild_id)
			FOR SHARE OF a`;
		return !!source;
	};
}

/** A room key has no team id. A name used in another team is not evidence of ownership. */
export function workSources(database: () => SQL, teamId: string): ReadSources {
	return async ({
		ownerId,
		identity,
		agents,
		groups,
		checkSession,
		record,
	}) => {
		if (
			!ownerId ||
			ownerId === SYSTEM_PRINCIPAL ||
			(record && (!identity || agents.length + groups.length !== 1)) ||
			(identity !== null && (!identity?.provider || !identity.subject))
		)
			return undefined;
		const wanted = JSON.stringify([
			...agents.map((name) => ({ kind: "agent", name })),
			...groups.map((name) => ({ kind: "group", name })),
		]);
		return database().begin(
			record
				? "isolation level repeatable read"
				: "isolation level repeatable read, read only",
			async (sql) => {
				if (checkSession && !(await checkSession(sql))) return undefined;
				const [grant] = await sql`
				SELECT 1 FROM principals p JOIN principal_roles r ON r.principal_id = p.id AND r.role = 'owner'
				WHERE p.id = ${ownerId} AND p.disabled_at IS NULL
				AND ${
					identity === null
						? sql`true`
						: sql`EXISTS (SELECT 1 FROM principal_identities i WHERE i.principal_id = p.id
					AND i.provider = ${identity.provider} AND i.subject = ${identity.subject}
					${record ? sql`FOR SHARE` : sql``})`
				} ${record ? sql`FOR SHARE OF p, r` : sql``}`;
				if (!grant) return undefined;
				// Archive and removal can run outside the channel queue. Pin the exact definition
				// through the write, without holding a lock while a turn waits or runs.
				if (record) {
					const [locked] = agents.length
						? await sql`SELECT 1 FROM agents WHERE guild_id=${teamId} AND name=${agents[0]} AND status='active' FOR SHARE`
						: await sql`SELECT 1 FROM agent_groups WHERE guild_id=${teamId} AND name=${groups[0]} AND status='active' FOR SHARE`;
					if (!locked) return undefined;
				}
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
				const snapshot = { teamId, rooms };
				if (record && rooms.length === 1) await record(sql, snapshot);
				return snapshot;
			},
		);
	};
}
