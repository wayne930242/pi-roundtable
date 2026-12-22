import { createHash } from "node:crypto";
import type { SQL } from "bun";
import type { Authenticated } from "../auth/authenticator.ts";
import { notFound } from "./api-http.ts";
import { SearchCursors, searchContext, searchScope } from "./search-cursor.ts";
import type { Search, SegmentRoom } from "./segment-log.ts";

const MAX_WALKS = 256;
const MAX_DIGESTS = 65_536;
export const MAX_BYTES = 4 * 1024 * 1024;
// Also bound the number of ranges the database ever aggregates for one walk.
export const MAX_RANGES = 65_536;

interface Grants {
	generations: ReadonlySet<string>;
	excluded: ReadonlySet<string>;
}

interface Snapshot extends Grants {
	expires: number;
	/** ASCII int8multirange or first id + ':' + hex bitmap. Never message bodies. */
	visible: string;
}

const digest = (room: string) =>
	createHash("sha256").update(room).digest("hex");
const size = (walk: Grants) => walk.generations.size + walk.excluded.size;

/** A previously excluded room regaining access invalidates the walk. A room born
 * later, or not yet committed at the first grant, waits for a new search. */
function restrict<T extends SegmentRoom>(
	live: ReadonlyMap<string, T>,
	cutoff: string,
	original?: Grants,
) {
	const rooms = new Map<string, T>();
	for (const [key, room] of live) {
		if ((room.opened ?? room.born) > cutoff) continue;
		if (original && !original.generations.has(room.generation)) {
			if (original.excluded.has(digest(key))) throw notFound();
			continue;
		}
		rooms.set(key, room);
	}
	return rooms;
}

export type Grant<T extends SegmentRoom> = (
	excluded?: Set<string>,
) => Promise<Map<string, T>>;

/** One immutable entry per paged search on this endpoint, not one per cursor. */
export class SearchSnapshots {
	readonly #walks = new Map<string, Snapshot>();
	readonly #cursors = new SearchCursors();

	async open<T extends SegmentRoom>(
		sql: SQL,
		{ query, before, cursor, current }: Search,
		admission: Authenticated,
		grant: Grant<T>,
	) {
		// Numeric before is a live search. It cannot acquire a snapshot mid-walk.
		if (before !== undefined) return { rooms: await grant(), before };
		// A query never holds NUL, so a cursor of one filter cannot continue the other.
		const context = searchContext(
			admission,
			current ? `${query}\0current` : query,
		);
		const position =
			cursor === null ? undefined : this.#cursors.read(context, cursor);
		const saved = position && this.read(position.snapshot);
		const expires =
			position?.expires ??
			Math.min(
				Date.now() + 15 * 60_000,
				admission.expiresAt?.getTime() ?? Infinity,
			);
		// Pin the database clock before the first grant, including the thread scan.
		const cutoff: string =
			position?.cutoff ??
			(
				await sql`
			SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cutoff`
			)[0].cutoff;
		const excluded = new Set<string>();
		const rooms = restrict(
			await grant(saved ? undefined : excluded),
			cutoff,
			saved,
		);
		const { sources, scope } = searchScope(rooms, position);
		const original = saved ?? {
			generations: new Set(sources.map((room) => room.generation)),
			excluded: new Set([...excluded].map(digest)),
		};
		return {
			rooms,
			before: position?.before,
			visible: saved?.visible,
			finish: (
				live: ReadonlyMap<string, SegmentRoom>,
				last: number | undefined,
				visible?: string | null,
			) => {
				// A final grant may yield long enough for eviction or expiry, even on the last page.
				if (position) this.read(position.snapshot);
				if (
					expires <= Date.now() ||
					searchScope(restrict(live, cutoff, original)).scope !== scope
				)
					throw notFound();
				if (last === undefined) return;
				const ids = saved?.visible ?? visible;
				if (!ids) throw notFound();
				const snapshot =
					position?.snapshot ??
					this.save({ ...original, visible: ids, expires });
				return this.#cursors.issue(context, {
					before: last,
					snapshot,
					expires,
					scope,
					cutoff,
				});
			},
		};
	}

	save(snapshot: Snapshot) {
		const now = Date.now();
		let bytes = snapshot.visible.length;
		let digests = size(snapshot);
		if (snapshot.expires <= now || bytes > MAX_BYTES || digests > MAX_DIGESTS)
			throw notFound();
		for (const [id, walk] of this.#walks) {
			if (walk.expires <= now) this.#walks.delete(id);
			else {
				bytes += walk.visible.length;
				digests += size(walk);
			}
		}
		for (const [id, walk] of this.#walks) {
			if (
				this.#walks.size < MAX_WALKS &&
				bytes <= MAX_BYTES &&
				digests <= MAX_DIGESTS
			)
				break;
			this.#walks.delete(id);
			bytes -= walk.visible.length;
			digests -= size(walk);
		}
		const id = crypto.randomUUID();
		this.#walks.set(id, snapshot);
		return id;
	}

	read(id: string) {
		const walk = this.#walks.get(id);
		if (!walk || walk.expires <= Date.now()) {
			this.#walks.delete(id);
			throw notFound();
		}
		return walk;
	}
}
