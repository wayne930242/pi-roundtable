import type { SQL } from "bun";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import type { AgentServer } from "../plugin-api/services.ts";

type ReadSources = NonNullable<AgentServer["archiveSources"]>;
type Source = NonNullable<Awaited<ReturnType<ReadSources>>>["agents"][number];

/** Room keys omit the team. Never attribute a shared name to the team that happens to be loaded. */
export function archiveSources(
	database: () => SQL,
	teamId: string,
): ReadSources {
	return async ({ ownerId, identity, names, checkSession, snapshot }) => {
		const { provider, subject } = identity;
		if (!ownerId || ownerId === SYSTEM_PRINCIPAL || !provider || !subject)
			return undefined;
		const candidates = [...names];
		const read = async (sql: SQL) => {
			// The left join distinguishes an authorized empty archive from a lost owner grant.
			const rows: (Source | { name: null })[] = await sql`
				SELECT a.name, a.parent, a.origin,
					to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
					extract(epoch FROM a.created_at)::text AS generation
				FROM principals p JOIN principal_roles r ON r.principal_id = p.id AND r.role = 'owner'
				JOIN principal_identities i ON i.principal_id = p.id AND i.provider = ${provider} AND i.subject = ${subject}
				LEFT JOIN agents a ON a.guild_id = ${teamId} AND a.status = 'archived'
					AND ${candidates.length ? sql`a.name IN ${sql(candidates)}` : sql`false`}
					AND NOT EXISTS (SELECT 1 FROM agents b WHERE b.name = a.name AND b.guild_id <> a.guild_id)
				WHERE p.id = ${ownerId} AND p.disabled_at IS NULL`;
			if (!rows.length) return undefined;
			const agents = rows.filter((row): row is Source => row.name !== null);
			return { teamId, agents };
		};
		if (snapshot)
			return !checkSession || (await checkSession(snapshot))
				? read(snapshot)
				: undefined;
		const sql = database();
		if (!checkSession) return read(sql);
		return sql.begin(
			"isolation level repeatable read, read only",
			async (tx) => ((await checkSession(tx)) ? read(tx) : undefined),
		);
	};
}
