import type { ChannelKey } from "pi-roundtable";
import type { ConnectorRequestCardView } from "../api-types.ts";
import { notFound } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import type { Rooms } from "../app/rooms.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type { WebThreads } from "../app/threads.ts";
import { workLogin } from "../app/work-handoff.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import type { HostAccess } from "../host/access.ts";
import { json } from "../http.ts";
import { viewerOf } from "../web-app.ts";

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
	{ visitor }: Authenticated,
	key: ChannelKey,
): Promise<Pick<ConnectorRequestCardView, "source" | "thread"> | undefined> {
	if (await host.excluded?.(key)) return;
	const found = host.registry.hostKindOf(key);
	if (found) {
		if (await access.lookup(viewerOf(visitor), key))
			return { source: found.kind.kind };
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
		const { visitor, actor, session, expiresAt } = admission;
		const owner = visitor.principal.id;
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
		const granted = new Map<string, number>();
		const unwatch = sources.access.onForget(({ principalId, room }) => {
			if (principalId !== undefined && principalId !== owner) return;
			if (room === undefined ? checking.size : checking.has(room))
				changed = true;
		});
		try {
			const cards: ConnectorRequestCardView[] = [];
			for (const row of await store.pending(owner, host.surface)) {
				const key = row.conversation;
				const hosted = host.registry.isHostRoom(key);
				if (hosted) checking.add(key);
				const source = await sourceOf(host, sources, admission, key);
				if (!source) continue;
				if (hosted)
					granted.set(
						key,
						Math.max(granted.get(key) ?? 0, row.expiresAt.getTime()),
					);
				cards.push({
					id: row.id,
					...(NAME.test(row.name) && { name: row.name }),
					...source,
					expiresAt: row.expiresAt.toISOString(),
				});
			}
			// A source lookup can outlast the original login or an onboarding grant.
			const expiry = await workLogin(host, request, admission);
			const current = await host.authenticator.recheck({ actor, session });
			if (
				"refusal" in current ||
				current.visitor.tier !== "owner" ||
				current.visitor.principal.id !== owner ||
				current.visitor.speakerId !== visitor.speakerId ||
				current.visitor.principal.disabled ||
				changed ||
				request.signal.aborted ||
				login?.veto() ||
				(expiresAt && expiresAt.getTime() <= Date.now()) ||
				(expiry && expiry.getTime() <= Date.now())
			)
				throw notFound();
			watch(owner, granted);
			return json({
				cards: cards.filter((card) => Date.parse(card.expiresAt) > Date.now()),
			});
		} finally {
			unwatch();
			off();
			login?.close();
		}
	};
}
