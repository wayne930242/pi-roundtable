import type { ChannelKey, Logger } from "pi-roundtable";
import { dropRoom, roomDelivery } from "../app/room-delivery.ts";
import { viewerOfSocket } from "../app/socket.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type {
	HostRoomAccess,
	RoomAccess,
	Viewer,
	WebAppRegistry,
} from "../web-app.ts";

/** How long an answer of a kind's `access` is trusted: 10 seconds. */
export const ACCESS_TTL_MS = 10_000;

type ChangedAccess = { room?: string; principalId?: string };

interface Entry {
	at: number;
	/** What the kind said then; undefined = no access. */
	access: RoomAccess | undefined;
}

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
 * changed. A frame is delivered only to a socket whose person the memo says may read, so a revoked
 * reader stops receiving within the TTL even if the host never says so, and an error of the
 * kind's is a refusal, never a pass.
 */
export class HostAccess implements HostRoomAccess {
	readonly #options: HostAccessOptions;
	readonly #memo = new Map<string, Entry>();
	readonly #watches = new Set<{
		principalId: string;
		rooms: ReadonlySet<string>;
	}>();
	readonly #listeners = new Set<(where: ChangedAccess) => void>();
	readonly #inflight = new Map<string, Promise<Entry | undefined>>();
	readonly #ttl: number;
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(options: HostAccessOptions) {
		this.#options = options;
		this.#ttl = options.ttlMs ?? ACCESS_TTL_MS;
	}

	#now(): number {
		return (this.#options.now ?? Date.now)();
	}

	static #key(principalId: string, room: string): string {
		return `${principalId}\u0000${room}`;
	}

	/** Re-asks about the rooms that are followed, a few times per TTL. */
	start(): void {
		if (this.#timer) return;
		this.#timer = setInterval(
			() => this.#refresh(this.#ttl / 2),
			Math.max(50, this.#ttl / 4),
		);
		this.#timer.unref?.();
	}

	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
		this.#memo.clear();
		this.#inflight.clear();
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
		const key = HostAccess.#key(viewer.principalId, room);
		const found = this.#memo.get(key);
		if (found && this.#now() - found.at <= this.#ttl) return found.access;
		const entry = await this.#ask(viewer, room);
		return this.#memo.get(key) === entry ? entry?.access : undefined;
	}

	async read(viewer: Viewer, room: ChannelKey): Promise<boolean> {
		return (await this.of(viewer, room)) !== undefined;
	}

	/** The same fresh grant for starting a render and for checking the audience. */
	current(connection: AppSocket, room: string): RoomAccess | undefined {
		const found = this.#memo.get(
			HostAccess.#key(connection.principal.id, room),
		);
		if (found && this.#now() - found.at <= this.#ttl) return found.access;
	}

	readNow(connection: AppSocket, room: string): boolean {
		return this.current(connection, room) !== undefined;
	}

	/** A missing entry is a superseded query, not a refusal by the kind. Register
	 * the query before calling the host, which can itself announce a change. */
	#ask(viewer: Viewer, room: string): Promise<Entry | undefined> {
		const key = HostAccess.#key(viewer.principalId, room);
		const running = this.#inflight.get(key);
		if (running) return running;
		const answer: Promise<Entry | undefined> = Promise.resolve().then(
			async () => {
				if (this.#inflight.get(key) !== answer) return;
				try {
					const access = await this.lookup(viewer, room);
					if (this.#inflight.get(key) !== answer) return;
					const entry = { at: this.#now(), access };
					this.#memo.set(key, entry);
					return entry;
				} finally {
					if (this.#inflight.get(key) === answer) this.#inflight.delete(key);
				}
			},
		);
		this.#inflight.set(key, answer);
		return answer;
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

	/** A targeted refresh must not wait on another room's or person's lookup. */
	#refresh(olderThan: number, where?: ChangedAccess): Promise<unknown> {
		const asks: Promise<unknown>[] = [];
		this.#options.sockets.each(
			(connection) =>
				connection.subscriptions.size > 0 &&
				(where?.principalId === undefined ||
					where.principalId === connection.principal.id),
			(connection) => {
				const viewer = viewerOfSocket(connection);
				for (const room of [...connection.subscriptions]) {
					if (where?.room !== undefined && room !== where.room) continue;
					const key = HostAccess.#key(viewer.principalId, room);
					const found = this.#memo.get(key);
					if (found && this.#now() - found.at < olderThan) continue;
					const release =
						where &&
						roomDelivery(connection, room, this.#options.logger).hold();
					asks.push(
						this.#ask(viewer, room).then(
							(entry) => {
								const current = entry && this.#memo.get(key) === entry;
								release?.(!!current && !!entry?.access);
								if (!current || entry?.access) return;
								// The person lost the room: stop following it and tell their page.
								if (!connection.subscriptions.delete(room)) return;
								dropRoom(connection, room);
								if (connection.focus === room) connection.focus = undefined;
								this.#options.revoked?.(connection, room);
							},
							() => release?.(false),
						),
					);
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
		for (const key of new Set([
			...this.#memo.keys(),
			...this.#inflight.keys(),
		])) {
			const [principalId, room] = key.split("\u0000");
			if (where.room !== undefined && room !== where.room) continue;
			if (where.principalId !== undefined && principalId !== where.principalId)
				continue;
			this.#memo.delete(key);
			this.#inflight.delete(key);
		}
		// Install the follower holds before any listener can publish another frame.
		// The actual kind reads start on the next microtask.
		const refreshed = this.#refresh(0, where);
		for (const listener of this.#listeners) listener(where);
		return refreshed;
	}
}
