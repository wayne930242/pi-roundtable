import type { ChannelKey, Logger } from "pi-roundtable";
import { sameCardViewer } from "../app/card-viewer.ts";
import { dropRoom, roomDelivery } from "../app/room-delivery.ts";
import { pendingRoleCheck, viewerOfSocket } from "../app/socket-options.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type {
	HostRoomAccess,
	RoomAccess,
	Viewer,
	WebAppRegistry,
} from "../web-app.ts";
import { RoomGrants } from "./room-grants.ts";

/** How long an answer of a kind's `access` is trusted: 10 seconds. */
export const ACCESS_TTL_MS = 10_000;

type ChangedAccess = { room?: string; principalId?: string };

export interface HostAccessOptions {
	registry: Pick<WebAppRegistry, "hostKindOf">;
	sockets: Pick<Sockets, "each">;
	logger: Logger;
	/** The clock, in milliseconds; default `Date.now`. */
	now?: () => number;
	/** How long an answer is trusted; default 10 s. */
	ttlMs?: number;
	/** Hears that a person's reading of a room was cut off, so their page can be told. */
	revoked?(connection: AppSocket, room: string): void;
}

/**
 * What decides who reads a host room right now: the kind's `access`, asked again at least every
 * ten seconds for as long as anyone follows the room, and at once when the host says access
 * changed. A frame is delivered only to a socket whose own viewer may read, so a revoked
 * reader stops receiving within the TTL even if the host never says so, and an error of the
 * kind's is a refusal, never a pass.
 */
export class HostAccess implements HostRoomAccess {
	readonly #options: HostAccessOptions;
	readonly #memo: RoomGrants;
	readonly #watches = new Set<{
		principalId: string;
		rooms: ReadonlySet<string>;
	}>();
	readonly #listeners = new Set<(where: ChangedAccess) => void>();
	readonly #ttl: number;
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(options: HostAccessOptions) {
		this.#options = options;
		this.#ttl = options.ttlMs ?? ACCESS_TTL_MS;
		this.#memo = new RoomGrants(
			(viewer, room) => this.lookup(viewer, room),
			options.now ?? Date.now,
			this.#ttl,
		);
	}

	/** Re-asks about the rooms that are followed, a few times per TTL. */
	start(): void {
		if (this.#timer) return;
		this.#timer = setInterval(
			() => {
				this.#memo.prune();
				void this.#refresh();
			},
			Math.max(50, this.#ttl / 4),
		);
		this.#timer.unref?.();
	}

	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
		this.#memo.forget({});
		this.#watches.clear();
		this.#options.sockets.each(
			() => true,
			(connection) => dropRoom(connection),
		);
	}

	/** One live approval request. Never join or populate the delivery memo: another
	 * identity of this principal can have different roles. Forget also fences in-flight reads. */
	watchRead(principalId: string, rooms: ReadonlySet<string>) {
		const watch = { principalId, rooms };
		this.#watches.add(watch);
		const veto = () => !this.#watches.has(watch);
		return {
			read: async (viewer: Viewer, room: ChannelKey) => {
				if (viewer.principalId !== principalId || !rooms.has(room) || veto())
					return false;
				const found = this.#options.registry.hostKindOf(room);
				if (!found) return false;
				const access = await found.kind.access(viewer, found.id);
				return access?.read === true && !veto();
			},
			veto,
			close: () => {
				this.#watches.delete(watch);
			},
		};
	}

	/** What the kind grants the viewer in the room now, from the memo when it is fresh; undefined for no access. */
	async of(viewer: Viewer, room: string): Promise<RoomAccess | undefined> {
		const found = this.#memo.current(viewer, room);
		if (found) return found.access;
		const entry = await this.#memo.ask(viewer, room);
		return this.#memo.current(viewer, room) === entry
			? entry?.access
			: undefined;
	}

	async read(viewer: Viewer, room: ChannelKey): Promise<boolean> {
		return (await this.of(viewer, room)) !== undefined;
	}

	/** Bind even an unfinished first join. One socket's concurrent joins share
	 * a lookup only while its reader facts have stayed the same throughout. */
	reader(connection: AppSocket): Viewer | undefined {
		this.#sync(connection);
		const viewer = connection.roomReader?.viewer;
		if (viewer?.principalId === connection.principal.id) return viewer;
	}

	/** The same fresh grant for starting a render and for checking the audience. */
	current(connection: AppSocket, room: string): RoomAccess | undefined {
		const viewer = connection.roomReader?.viewer;
		if (viewer && sameCardViewer(viewer, viewerOfSocket(connection)))
			return this.#memo.current(viewer, room)?.access;
	}

	readNow(connection: AppSocket, room: string): boolean {
		return this.current(connection, room) !== undefined;
	}

	/** Ask the same authority without sharing an earlier in-flight answer across a grant change. */
	async lookup(viewer: Viewer, room: string): Promise<RoomAccess | undefined> {
		const found = this.#options.registry.hostKindOf(room);
		if (!found) return;
		try {
			return await found.kind.access(viewer, found.id);
		} catch (error) {
			this.#options.logger.warn(
				{ kind: found.kind.kind, err: error },
				"a kind of room could not say who may read; the room stays closed",
			);
			return;
		}
	}

	/** Retire every grant before the next gate, renderer or kind can run.
	 * A relink cannot transfer an existing subscription to another principal. */
	#sync(
		connection: AppSocket,
		onChange?: "defer",
	): Promise<unknown>[] | undefined {
		if (connection.relinked) return;
		const next = viewerOfSocket(connection);
		const old = connection.roomReader;
		if (old?.viewer && sameCardViewer(old.viewer, next)) return;
		// Retire even a temporary mismatch. While the verifier is editing its
		// array, only its reply can supply a viewer for the next room check.
		if (old?.login?.pending()) return [];
		// Even the first subscribe can cross an edit between its login and
		// the end of its gate check, before this socket has a room reader.
		const login = pendingRoleCheck(connection);
		old?.close();
		const viewer =
			login || onChange === "defer"
				? undefined
				: Object.freeze({ ...next, roles: Object.freeze([...next.roles]) });
		connection.roomReader = {
			viewer,
			login,
			recheck: (mode) => {
				this.#sync(connection, mode);
			},
			close: () => {
				login?.release();
				if (viewer) this.#memo.retire(viewer);
				delete connection.roomReader;
			},
		};
		const checks = [];
		for (const room of connection.subscriptions) {
			if (viewer) checks.push(this.#check(connection, viewer, room, true));
			else roomDelivery(connection, room, this.#options.logger).hold();
		}
		return checks;
	}

	#check(
		connection: AppSocket,
		viewer: Viewer,
		room: string,
		hold: boolean,
	): Promise<void> {
		const release = hold
			? roomDelivery(connection, room, this.#options.logger).hold()
			: undefined;
		return this.#memo.ask(viewer, room).then(
			(entry) => {
				if (
					!entry ||
					this.#memo.current(viewer, room) !== entry ||
					connection.roomReader?.viewer !== viewer
				)
					return;
				// A verifier may have mutated a shared roles array during the read.
				if (this.#sync(connection)) return;
				release?.(!!entry.access);
				if (entry.access || !connection.subscriptions.delete(room)) return;
				dropRoom(connection, room);
				if (connection.focus === room) connection.focus = undefined;
				this.#options.revoked?.(connection, room);
			},
			() => release?.(false),
		);
	}

	/** A targeted refresh must not wait on another room's or person's lookup. */
	#refresh(where?: ChangedAccess): Promise<unknown> {
		const asks: Promise<unknown>[] = [];
		this.#options.sockets.each(
			(connection) =>
				connection.subscriptions.size > 0 &&
				(where?.principalId === undefined ||
					where.principalId === connection.principal.id),
			(connection) => {
				const replaced = this.#sync(connection);
				if (replaced) {
					asks.push(...replaced);
					return;
				}
				const viewer = connection.roomReader?.viewer;
				if (!viewer || viewer.principalId !== connection.principal.id) return;
				for (const room of connection.subscriptions) {
					if (where?.room !== undefined && room !== where.room) continue;
					if (!where && !this.#memo.due(viewer, room)) continue;
					asks.push(this.#check(connection, viewer, room, !!where));
				}
			},
		);
		return Promise.allSettled(asks);
	}

	/** Projections outside the room subscriptions also need to drop stale grants. */
	onForget(listener: (where: ChangedAccess) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Drops what is remembered of a room, of everyone's or one person's, and asks the followers again at once. */
	forget(where: ChangedAccess): Promise<unknown> {
		for (const watch of this.#watches) {
			if (where.room !== undefined && !watch.rooms.has(where.room)) continue;
			if (
				where.principalId !== undefined &&
				watch.principalId !== where.principalId
			)
				continue;
			this.#watches.delete(watch);
		}
		this.#memo.forget(where);
		// Install the follower holds before any listener can publish another frame.
		// The actual kind reads start on the next microtask.
		const refreshed = this.#refresh(where);
		for (const listener of this.#listeners) listener(where);
		return refreshed;
	}
}
