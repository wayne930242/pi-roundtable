import { createHash } from "node:crypto";
import type { TransactionSQL } from "bun";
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
import type { SegmentRoom } from "./segment-log.ts";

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

/** Keep the identity, login and gate pinned across all asynchronous work, including the
 * last source lookup. No owner-tier shortcut, shared console actor or principal fallback. */
export function archiveAccess(
	host: ArchiveHost,
	policy: ArchivePolicy,
	request: Request,
	admission: Authenticated,
	pin: "required" | "optional" = "required",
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
		((pin === "required" || request.headers.has("x-task-principal")) &&
			request.headers.get("x-task-principal") !== encodeURIComponent(owner))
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
	async function prepare(
		roomsToCheck: string | ReadonlySet<string> | undefined,
		delivery: boolean | ((tx: TransactionSQL) => Promise<void>) = false,
		excluded?: Set<string>,
	) {
		const { directory, team } = host.agents;
		const teamId = team.teamId;
		if (!teamId) throw notFound();
		// Re-read the proxy assertion too: recheck alone only re-resolves its original actor.
		let fresh = admission;
		if (delivery && !oidc) {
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
		const candidates = new Map<string, ChannelKey>();
		for (const agent of directory.agents()) {
			const key = agentRoomKey(host.surface, agent.name);
			if (
				typeof roomsToCheck === "string"
					? roomsToCheck !== key
					: roomsToCheck && !roomsToCheck.has(key)
			)
				continue;
			if (agent.status !== "archived" || (await policy.excluded(key)))
				excluded?.add(key);
			else candidates.set(agent.name, key);
		}
		const checked = await host.authenticator.recheck({ actor, session });
		if ("refusal" in checked) throw notFound();
		check(checked.visitor);
		// Do not reuse the page's five-second gate memo for the delivery check.
		const gate = new Gate({ registry: host.registry });
		if ((await gate.required(viewerOf(checked.visitor))).length)
			throw notFound();
		veto();
		return async (snapshot?: TransactionSQL) => {
			// IDENTITY can cache a revoked link or role. Ask core for a live snapshot,
			// pinning the web session to the same actor and account in that snapshot.
			const sources = await host.agents.archiveSources?.({
				ownerId: owner,
				identity: { provider, subject },
				names: [...candidates.keys()],
				...(snapshot && { snapshot }),
				checkSession:
					session || typeof delivery === "function"
						? async (tx) => {
								if (session) {
									const [live] = await tx`
									SELECT 1 FROM web_sessions WHERE id_hash = ${Buffer.from(session, "hex")}
									AND principal_id = ${owner} AND expires_at > now()
									AND actor->>'provider' = ${provider} AND actor->>'subject' = ${subject}`;
									if (!live) return false;
								}
								if (typeof delivery === "function") await delivery(tx);
								return true;
							}
						: undefined,
			});
			if (sources?.teamId !== teamId || team.teamId !== teamId)
				throw notFound();
			const rooms = new Map<string, SegmentRoom>();
			for (const {
				name,
				parent,
				origin,
				createdAt: born,
				generation: birth,
			} of sources.agents) {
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
					origin: parent && origin && origin === agent.origin ? origin : null,
					generation,
					born,
				});
			}
			veto();
			check(fresh.visitor, fresh.expiresAt);
			return rooms;
		};
	}
	return {
		prepare,
		async scope(
			rooms: string | ReadonlySet<string> | undefined,
			delivery: boolean | ((tx: TransactionSQL) => Promise<void>),
			excluded?: Set<string>,
		) {
			return (await prepare(rooms, delivery, excluded))();
		},
		veto,
		close() {
			off();
			login?.close();
		},
	};
}
