import { createHash } from "node:crypto";
import { agentRoomKey, type ChannelKey } from "pi-roundtable";
import {
	type Authenticated,
	WEB_CONSOLE_IDENTITY,
} from "../auth/authenticator.ts";
import { Gate } from "../gate.ts";
import type { Visitor } from "../visitors.ts";
import { viewerOf } from "../web-app.ts";
import { notFound } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import type { ArchiveRoom } from "./archive-log.ts";

export type ArchivePolicy = NonNullable<OwnerAppOptions["archivedHistory"]>;
export type ArchiveHost = Pick<
	OwnerAppOptions,
	| "database"
	| "authenticator"
	| "authMode"
	| "gate"
	| "registry"
	| "surface"
	| "agents"
>;

interface SourceRow {
	name: string | null;
	parent: string | null;
	born: string;
	birth: string;
}

/** Keep the identity, login and gate pinned across all asynchronous work, including the
 * last source lookup. No owner-tier shortcut, shared console actor or principal fallback. */
export function archiveAccess(
	host: ArchiveHost,
	policy: ArchivePolicy,
	request: Request,
	admission: Authenticated,
) {
	const { owner } = policy;
	const { actor, session, visitor, expiresAt } = admission;
	const speaker = visitor.speakerId;
	const oidc = host.authMode === "oidc";
	if (
		!actor?.subject ||
		!actor.provider ||
		speaker === WEB_CONSOLE_IDENTITY ||
		(oidc
			? !session || !admission.watchSession
			: host.authMode !== "verifier" || session !== undefined) ||
		request.headers.get("x-task-principal") !== encodeURIComponent(owner)
	)
		throw notFound();
	const { provider, subject } = actor;
	const check = (who: Visitor, expiry?: Date) => {
		if (
			who.tier !== "owner" ||
			who.principal.disabled ||
			who.principal.id !== owner ||
			who.speakerId !== speaker ||
			speaker !== `${provider}:${subject}` ||
			actor.provider !== provider ||
			actor.subject !== subject ||
			(expiry !== undefined && !(expiry.getTime() > Date.now()))
		)
			throw notFound();
	};
	check(visitor, expiresAt);
	const login = admission.watchSession?.();
	let invalidated = false;
	const off = host.gate.onChanged((id) => {
		if (id === owner) invalidated = true;
	});
	const veto = () => {
		check(visitor, expiresAt);
		if (invalidated || login?.veto()) throw notFound();
	};
	return {
		async scope(room: string | undefined, delivering: boolean) {
			const {
				agents: { directory, team },
				database: sql,
			} = host;
			const teamId = team.teamId;
			if (!teamId) throw notFound();
			const candidates = new Map<string, ChannelKey>();
			for (const agent of directory.agents()) {
				if (agent.status !== "archived") continue;
				const key = agentRoomKey(host.surface, agent.name);
				if (room !== undefined && room !== key) continue;
				if (!(await policy.excluded(key))) candidates.set(agent.name, key);
			}
			// Re-read the proxy assertion too: recheck alone only re-resolves its original actor.
			let fresh = admission;
			if (delivering && !oidc) {
				const current = await host.authenticator.authenticate(request);
				if (
					"refusal" in current ||
					current.actor?.provider !== provider ||
					current.actor.subject !== subject
				)
					throw notFound();
				fresh = current;
				check(fresh.visitor, fresh.expiresAt);
			}
			const checked = await host.authenticator.recheck({ actor, session });
			if ("refusal" in checked) throw notFound();
			check(checked.visitor);
			// Do not reuse the page's five-second gate memo for the delivery check.
			const gate = new Gate({ registry: host.registry });
			if ((await gate.required(viewerOf(checked.visitor))).length)
				throw notFound();
			veto();
			// IDENTITY may cache external changes. Require the live link, account and role
			// in the same snapshot as the archive. Web room keys carry no team id; a name
			// also held on another team cannot identify a unique source.
			const names = [...candidates.keys()];
			const rows: SourceRow[] = await sql`
				SELECT a.name, a.parent, a.created_at::text AS born, extract(epoch FROM a.created_at)::text AS birth
				FROM principals p JOIN principal_roles r ON r.principal_id = p.id AND r.role = 'owner'
				JOIN principal_identities i ON i.principal_id = p.id AND i.provider = ${provider} AND i.subject = ${subject}
				LEFT JOIN agents a ON a.guild_id = ${teamId} AND a.status = 'archived'
					AND ${names.length ? sql`a.name IN ${sql(names)}` : sql`false`}
					AND NOT EXISTS (SELECT 1 FROM agents b WHERE b.name = a.name AND b.guild_id <> a.guild_id)
				WHERE p.id = ${owner} AND p.disabled_at IS NULL
				${
					session
						? sql`AND EXISTS (SELECT 1 FROM web_sessions w WHERE w.id_hash = ${Buffer.from(session, "hex")}
					AND w.principal_id = p.id AND w.expires_at > now()
					AND w.actor->>'provider' = i.provider AND w.actor->>'subject' = i.subject)`
						: sql``
				}`;
			if (!rows.length || team.teamId !== teamId) throw notFound();
			const rooms = new Map<string, ArchiveRoom>();
			for (const { name, parent, born, birth } of rows) {
				if (!name) continue;
				const key = candidates.get(name);
				if (!key) continue;
				const agent = directory.agent(name);
				const place = directory.placeOwner?.(key);
				if (
					place?.kind !== "agent" ||
					place.name !== name ||
					agent?.name !== name ||
					agent.status !== "archived" ||
					(agent.parent ?? null) !== parent
				)
					continue;
				const generation = createHash("sha256")
					.update(JSON.stringify([teamId, key, birth]))
					.digest("hex");
				rooms.set(key, {
					name,
					room: key,
					displayName: agent.displayName,
					helper: parent !== null,
					generation,
					born,
				});
			}
			veto();
			check(fresh.visitor, fresh.expiresAt);
			return rooms;
		},
		veto,
		close() {
			off();
			login?.close();
		},
	};
}
