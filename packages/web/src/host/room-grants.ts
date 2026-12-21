import { sameCardViewer } from "../app/card-viewer.ts";
import type { RoomAccess, Viewer } from "../web-app.ts";

interface Entry {
	at: number;
	access: RoomAccess | undefined;
}

interface Slot {
	entry?: Entry;
	pending?: Promise<Entry | undefined>;
}

interface Reader {
	facts: Viewer;
	rooms: Map<string, Slot>;
}

/** Each HTTP request supplies its own viewer. A subscription keeps one private
 * viewer for the lifetime of its socket's current identity, never a login id.
 * The invalidation index must not keep completed requests or closed sockets alive. */
export class RoomGrants {
	#readers = new WeakMap<Viewer, Reader>();
	readonly #index = new Set<WeakRef<Reader>>();

	constructor(
		private readonly lookup: (
			viewer: Viewer,
			room: string,
		) => Promise<RoomAccess | undefined>,
		private readonly now: () => number,
		private readonly ttl: number,
	) {}

	#reader(viewer: Viewer): Reader {
		const current = this.#readers.get(viewer);
		if (current && sameCardViewer(current.facts, viewer)) return current;
		const reader: Reader = {
			facts: { ...viewer, roles: [...viewer.roles] },
			rooms: new Map(),
		};
		this.#readers.set(viewer, reader);
		this.#index.add(new WeakRef(reader));
		return reader;
	}

	/** Do not accumulate timer waiters behind a slow kind. */
	due(viewer: Viewer, room: string): boolean {
		const slot = this.#readers.get(viewer)?.rooms.get(room);
		return (
			!slot?.pending &&
			(!slot?.entry || this.now() - slot.entry.at >= this.ttl / 2)
		);
	}

	current(viewer: Viewer, room: string): Entry | undefined {
		const reader = this.#readers.get(viewer);
		const entry = reader?.rooms.get(room)?.entry;
		if (
			reader &&
			entry &&
			this.now() - entry.at <= this.ttl &&
			sameCardViewer(reader.facts, viewer)
		)
			return entry;
	}

	/** Register before calling the kind: it can announce a change itself. An
	 * invalidated slot never wins, even if the facts change back before reply. */
	ask(viewer: Viewer, room: string): Promise<Entry | undefined> {
		const reader = this.#reader(viewer);
		const slot = reader.rooms.get(room) ?? {};
		if (slot.pending) return slot.pending;
		reader.rooms.set(room, slot);
		const current = () =>
			this.#readers.get(viewer) === reader &&
			reader.rooms.get(room) === slot &&
			sameCardViewer(reader.facts, viewer);
		slot.pending = Promise.resolve().then(async () => {
			try {
				if (!current()) return;
				const access = await this.lookup(viewer, room);
				if (!current()) return;
				const entry = { at: this.now(), access };
				slot.entry = entry;
				return entry;
			} finally {
				delete slot.pending;
			}
		});
		return slot.pending;
	}

	retire(viewer: Viewer): void {
		this.#readers.delete(viewer);
	}

	*#live() {
		for (const ref of this.#index) {
			const reader = ref.deref();
			if (reader) yield reader;
			else this.#index.delete(ref);
		}
	}

	prune(): void {
		const cutoff = this.now() - this.ttl;
		for (const { rooms } of this.#live())
			for (const [room, slot] of rooms)
				if (!slot.pending && (!slot.entry || slot.entry.at < cutoff))
					rooms.delete(room);
	}

	forget(where: { principalId?: string; room?: string }): void {
		if (where.principalId === undefined && where.room === undefined) {
			this.#readers = new WeakMap();
			this.#index.clear();
			return;
		}
		for (const { facts, rooms } of this.#live()) {
			if (
				where.principalId !== undefined &&
				where.principalId !== facts.principalId
			)
				continue;
			if (where.room === undefined) rooms.clear();
			else rooms.delete(where.room);
		}
	}
}
