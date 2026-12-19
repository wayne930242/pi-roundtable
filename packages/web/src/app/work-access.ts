import { createHash } from "node:crypto";
import type { TransactionSQL } from "bun";
import {
	agentRoomKey,
	type ChannelKey,
	channelKey,
	groupRoomKey,
	roomOf,
} from "pi-roundtable";
import type { Authenticated } from "../auth/authenticator.ts";
import { Gate } from "../gate.ts";
import type { Visitor } from "../visitors.ts";
import { viewerOf } from "../web-app.ts";
import { notFound } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import type { Rooms } from "./rooms.ts";
import type { SegmentRoom } from "./segment-log.ts";

type Snapshot = NonNullable<
	Awaited<ReturnType<NonNullable<OwnerAppOptions["agents"]["workSources"]>>>
>;

type ScopeOptions =
	| {
			beforeSnapshot?: () => Promise<void>;
			excluded?: Set<string>;
			record?: never;
	  }
	| {
			excluded?: never;
			beforeSnapshot?: never;
			record: (tx: TransactionSQL, generation: string) => Promise<void>;
	  };

export interface WorkRoom extends SegmentRoom {
	kind: "agent" | "group" | "thread";
	origin: string | null;
	/** PostgreSQL's exact thread creation time for locating its parent. */
	opened?: string;
	closed?: true;
	dismissed?: true;
}

interface Thread {
	id: string;
	parent: ChannelKey;
	title: string;
	open: boolean;
	dismissed: boolean;
	born: string;
	birth: string;
}

/** Unlike the list of rooms this also covers dismissed threads and never reads a last message. */
async function threadRooms(
	host: OwnerAppOptions,
	rooms: Rooms,
	excluded?: Set<string>,
) {
	const { database, surface } = host;
	const rows: Thread[] = await database`
		SELECT id, parent, title, open, dismissed_at IS NOT NULL AS dismissed,
			to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS born,
			extract(epoch FROM created_at)::text AS birth
		FROM web_threads WHERE starts_with(parent, ${`${surface}:`})`;
	const candidates: Thread[] = [];
	for (const row of rows) {
		const key = channelKey(surface, row.id);
		if (
			!roomOf(row.parent, [surface]) ||
			host.registry.isHostRoom(key) ||
			host.registry.isHostRoom(row.parent) ||
			(await host.excluded?.(key)) ||
			(await host.excluded?.(row.parent))
		) {
			excluded?.add(key);
			continue;
		}
		if (rooms.threadId(key) === row.id) candidates.push(row);
	}
	const found = new Map<ChannelKey, Thread>();
	if (!candidates.length) return found;
	// Exclusion checks can yield. Recheck existence and title in one read per grant,
	// including closed and dismissed threads that the room list omits.
	const ids = database.array(
		candidates.map((row) => row.id),
		"TEXT",
	);
	const live: Pick<Thread, "id" | "title">[] = await database`
		SELECT id, title FROM web_threads WHERE id = ANY(${ids})`;
	const titles = new Map(live.map((row) => [row.id, row.title]));
	for (const row of candidates) {
		if (titles.get(row.id) === row.title)
			found.set(channelKey(surface, row.id), row);
	}
	return found;
}

/** The owner who can already read these rooms, not the archive's designated reader.
 * Keep the original login pinned until the last live grant snapshot has returned. */
export function workAccess(
	host: OwnerAppOptions,
	rooms: Rooms,
	request: Request,
	admission: Authenticated,
	target?: ChannelKey,
	pin: "required" | "optional" = "required",
) {
	const { visitor, actor, session, expiresAt } = admission;
	const ownerId = visitor.principal.id;
	const speaker = visitor.speakerId;
	const identity = actor
		? { provider: actor.provider, subject: actor.subject }
		: null;
	const { team, directory } = host.agents;
	const teamId = team.teamId;
	if (
		!teamId ||
		!host.agents.workSources ||
		((pin === "required" || request.headers.has("x-task-principal")) &&
			request.headers.get("x-task-principal") !==
				encodeURIComponent(ownerId)) ||
		(host.authMode === "oidc"
			? !session || !identity || !admission.watchSession
			: session !== undefined) ||
		(identity
			? speaker !== `${identity.provider}:${identity.subject}`
			: host.authMode !== "verifier" || speaker !== ownerId)
	)
		throw notFound();
	let fresh = admission;
	function check(who: Visitor, expiry?: Date) {
		if (
			who.tier !== "owner" ||
			who.principal.disabled ||
			who.principal.id !== ownerId ||
			who.speakerId !== speaker ||
			(expiry !== undefined && !(expiry.getTime() > Date.now()))
		)
			throw notFound();
	}
	check(visitor, expiresAt);
	const login = admission.watchSession?.();
	let invalidated = false;
	const off = host.gate.onChanged((id) => {
		if (id === ownerId) invalidated = true;
	});
	const veto = () => {
		check(visitor, expiresAt);
		check(fresh.visitor, fresh.expiresAt);
		if (
			invalidated ||
			(target && request.signal.aborted) ||
			login?.veto() ||
			team.teamId !== teamId ||
			actor?.provider !== identity?.provider ||
			actor?.subject !== identity?.subject ||
			fresh.actor?.provider !== identity?.provider ||
			fresh.actor?.subject !== identity?.subject
		)
			throw notFound();
	};
	const generation = (key: string, birth: string) =>
		createHash("sha256")
			.update(JSON.stringify([teamId, key, birth]))
			.digest("hex");
	return {
		/** Pass true for a final permission check with no additional web rows to read. */
		async scope(
			delivery?: true | ((tx: TransactionSQL) => Promise<void>),
			options?: ScopeOptions,
		) {
			const record = options?.record;
			if ((delivery || target) && host.authMode !== "oidc") {
				const latest = await host.authenticator.authenticate(request);
				if ("refusal" in latest) throw notFound();
				fresh = latest;
			}
			veto();
			const checked = await host.authenticator.recheck({ actor, session });
			if ("refusal" in checked) throw notFound();
			check(checked.visitor);
			// Do not accept the console gate's five-second cache for either snapshot.
			if (
				(
					await new Gate({ registry: host.registry }).required(
						viewerOf(checked.visitor),
					)
				).length
			)
				throw notFound();
			const agents: string[] = [];
			const groups: string[] = [];
			for (const [items, keyOf, names] of [
				[directory.agents(), agentRoomKey, agents],
				[directory.groups(), groupRoomKey, groups],
			] as const) {
				for (const item of items) {
					const key = keyOf(host.surface, item.name);
					if (target && key !== target) continue;
					if (
						item.status !== "active" ||
						host.registry.isHostRoom(key) ||
						(await host.excluded?.(key)) ||
						!(await rooms.resolve(key))
					) {
						options?.excluded?.add(key);
						continue;
					}
					names.push(item.name);
				}
			}
			const threads = target
				? []
				: await threadRooms(host, rooms, options?.excluded);
			// Run any other endpoint's grant checks after login, before reserving a connection.
			if (options?.beforeSnapshot) await options.beforeSnapshot();
			veto();
			const sources = await host.agents.workSources?.({
				ownerId,
				identity,
				agents,
				groups,
				...(target &&
					record && {
						record: async (tx: TransactionSQL, snapshot: Snapshot) => {
							veto();
							const source = active(snapshot).get(target);
							if (!source) throw notFound();
							await record(tx, source.generation);
							veto();
						},
					}),
				checkSession: async (tx) => {
					if (session) {
						if (!identity) return false;
						const [live] =
							await tx`SELECT 1 FROM web_sessions WHERE id_hash = ${Buffer.from(session, "hex")}
							AND principal_id=${ownerId} AND expires_at>now()
							AND actor->>'provider'=${identity.provider} AND actor->>'subject'=${identity.subject}
							${record ? tx`FOR SHARE` : tx``}`;
						if (!live) return false;
					}
					if (typeof delivery === "function") await delivery(tx);
					return true;
				},
			});
			function active(sources: Snapshot | undefined) {
				if (!sources || sources.teamId !== teamId) throw notFound();
				const found = new Map<string, WorkRoom>();
				for (const {
					kind,
					name,
					parent,
					origin,
					createdAt,
					displayName,
					generation: birth,
				} of sources.rooms) {
					const key = (kind === "agent" ? agentRoomKey : groupRoomKey)(
						host.surface,
						name,
					);
					const owner = directory.placeOwner?.(key);
					const agent = kind === "agent" ? directory.agent(name) : undefined;
					const item = kind === "agent" ? agent : directory.group(name);
					if (
						owner?.kind !== kind ||
						owner.name !== name ||
						item?.status !== "active" ||
						item.displayName !== displayName ||
						(agent?.parent ?? null) !== parent ||
						(agent?.origin ?? null) !== origin ||
						!(kind === "agent" ? agents : groups).includes(name)
					)
						continue;
					found.set(key, {
						room: key,
						kind,
						name,
						displayName,
						born: createdAt,
						generation: generation(key, birth),
						helper: parent !== null,
						origin: parent ? origin : null,
					});
				}
				return found;
			}
			const found = active(sources);
			for (const [key, row] of threads) {
				// Thread UUIDs are never reused. Legacy replies have millisecond stamps; new ones default to microseconds.
				found.set(key, {
					room: key,
					kind: "thread",
					name: row.id,
					displayName: row.title,
					helper: false,
					born: new Date(row.born).toISOString(),
					opened: row.born,
					generation: generation(key, row.birth),
					origin: row.parent,
					...(!row.open && { closed: true }),
					...(row.dismissed && { dismissed: true }),
				});
			}
			veto();
			return found;
		},
		veto,
		close() {
			off();
			login?.close();
		},
	};
}
