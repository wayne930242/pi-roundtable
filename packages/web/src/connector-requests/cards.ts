import type { ChannelKey } from "pi-roundtable";
import type { ConnectorRequestCardView } from "../api-types.ts";
import { notFound } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { cardViewer, sameCardViewer } from "../app/card-viewer.ts";
import type { Rooms } from "../app/rooms.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type { WebThreads } from "../app/threads.ts";
import { workLogin } from "../app/work-handoff.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import type { HostAccess } from "../host/access.ts";
import { json } from "../http.ts";
import { type Viewer, viewerOf } from "../web-app.ts";

// The form can repair an invalid name. Only the MCP connector name grammar is safe for a caption.
const NAME = /^[a-z][a-z0-9-]{0,11}$/;

interface Sources {
	rooms: Rooms;
	threads: WebThreads;
	access: HostAccess;
	sockets: Sockets;
}

/** Never use a thread title or a host room id as chat text. */
async function sourceOf(
	host: OwnerAppOptions,
	{ rooms, threads, access }: Sources,
	viewer: Viewer,
	key: ChannelKey,
): Promise<Pick<ConnectorRequestCardView, "source" | "thread"> | undefined> {
	if (await host.excluded?.(key)) return;
	const found = host.registry.hostKindOf(key);
	if (found) {
		if (await access.lookup(viewer, key)) return { source: found.kind.kind };
		return;
	}
	const thread = rooms.threadId(key);
	if (thread) {
		const parent = (await threads.get(thread))?.parent as
			| ChannelKey
			| undefined;
		if (
			!parent ||
			host.registry.isHostRoom(parent) ||
			(await host.excluded?.(parent))
		)
			return;
		key = parent;
	}
	const room = await rooms.resolve(key);
	if (!room || room.kind === "thread") return;
	return {
		...(/^[a-zA-Z0-9_-]{1,64}$/.test(room.name) && { source: room.name }),
		...(thread && { thread: true }),
	};
}

/** A direct coordinator visit need not have listed or subscribed to the source.
 * Watch only grants this owner's tabs could have seen, never sending room keys. */
function watchSources({ access, sockets }: Sources) {
	const shown = new WeakMap<AppSocket, Map<string, number>>();
	const owners = (id: string | undefined, visit: (socket: AppSocket) => void) =>
		sockets.each(
			(socket) =>
				(id === undefined || id === socket.principal.id) &&
				sockets.reaches(socket, { owners: true }),
			visit,
		);
	access.onForget(({ principalId, room }) => {
		owners(principalId, (connection) => {
			const grants = shown.get(connection);
			if (!grants) return;
			for (const [key, end] of grants)
				if (end <= Date.now()) grants.delete(key);
			if (!grants.size || (room !== undefined && !grants.has(room))) return;
			if (room === undefined) grants.clear();
			else grants.delete(room);
			sockets.deliver(
				{ type: "changed", connectorSources: true },
				{ connection },
			);
		});
	});
	return (owner: string, sources: Map<string, number>) => {
		if (!sources.size) return;
		owners(owner, (socket) => {
			// A concurrent older response must not replace a newer source watch.
			const grants = shown.get(socket) ?? new Map<string, number>();
			for (const [key, end] of sources)
				grants.set(key, Math.max(end, grants.get(key) ?? 0));
			shown.set(socket, grants);
		});
	};
}

/** This owner-only projection is separate from both the chat log and the approval desk. */
export function connectorCardReader(host: OwnerAppOptions, sources: Sources) {
	const store = host.connectorCards;
	if (!store) return;
	const watch = watchSources(sources);
	return async (request: Request, admission: Authenticated) => {
		const { visitor, session, expiresAt } = admission;
		const owner = visitor.principal.id;
		const speaker = visitor.speakerId;
		const { provider, subject } = admission.actor ?? {};
		if (
			!owner ||
			visitor.tier !== "owner" ||
			request.headers.get("x-task-principal") !== encodeURIComponent(owner)
		)
			throw notFound();
		const login = admission.watchSession?.();
		let changed = false;
		const off = host.gate.onChanged((id) => {
			if (id === owner) changed = true;
		});
		const checking = new Set<string>();
		const granted = new Map<ChannelKey, number>();
		const unwatch = sources.access.onForget(({ principalId, room }) => {
			if (principalId !== undefined && principalId !== owner) return;
			if (room === undefined ? checking.size : checking.has(room))
				changed = true;
		});
		let validUntil = expiresAt?.getTime() ?? Infinity;
		const check = (fresh: Authenticated) => {
			validUntil = Math.min(validUntil, fresh.expiresAt?.getTime() ?? Infinity);
			if (
				fresh.visitor.principal.id !== owner ||
				fresh.visitor.speakerId !== speaker ||
				fresh.visitor.tier !== "owner" ||
				fresh.visitor.principal.disabled ||
				fresh.actor?.provider !== provider ||
				fresh.actor?.subject !== subject ||
				changed ||
				request.signal.aborted ||
				login?.veto() ||
				!(validUntil > Date.now())
			)
				throw notFound();
		};
		try {
			let viewer = cardViewer(visitor);
			const cards: { view: ConnectorRequestCardView; room?: ChannelKey }[] = [];
			for (const row of await store.pending(owner, host.surface)) {
				const key = row.conversation;
				const hosted = host.registry.isHostRoom(key);
				if (hosted) checking.add(key);
				const source = await sourceOf(host, sources, viewer, key);
				if (!source) continue;
				if (hosted)
					granted.set(
						key,
						Math.max(granted.get(key) ?? 0, row.expiresAt.getTime()),
					);
				cards.push({
					...(hosted && { room: key }),
					view: {
						id: row.id,
						...(NAME.test(row.name) && { name: row.name }),
						...source,
						expiresAt: row.expiresAt.toISOString(),
					},
				});
			}
			// Only narrow the original grants. A second change during this pass
			// must fail closed rather than retry indefinitely or publish a stale card.
			let fresh = (await workLogin(host, request, admission)) ?? admission;
			check(fresh);
			if (!sameCardViewer(viewer, viewerOf(fresh.visitor))) {
				viewer = cardViewer(fresh.visitor);
				for (const room of granted.keys()) {
					if (!(await sources.access.lookup(viewer, room)))
						granted.delete(room);
				}
				fresh = (await workLogin(host, request, fresh)) ?? fresh;
				check(fresh);
			}
			const current = await host.authenticator.recheck({
				actor: fresh.actor,
				session,
			});
			check(fresh);
			if (
				"refusal" in current ||
				current.visitor.principal.disabled ||
				!sameCardViewer(viewer, viewerOf(fresh.visitor)) ||
				!sameCardViewer(viewer, viewerOf(current.visitor))
			)
				throw notFound();
			watch(owner, granted);
			return json({
				cards: cards.flatMap(({ room, view }) =>
					(!room || granted.has(room)) &&
					Date.parse(view.expiresAt) > Date.now()
						? [view]
						: [],
				),
			});
		} finally {
			unwatch();
			off();
			login?.close();
		}
	};
}
