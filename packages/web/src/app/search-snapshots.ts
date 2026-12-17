import { notFound } from "./api-http.ts";

const MAX_WALKS = 256;
const MAX_BYTES = 4 * 1024 * 1024;
// Also bound the number of ranges the database ever aggregates for one walk.
export const MAX_RANGES = 65_536;

interface Snapshot {
	expires: number;
	/** PostgreSQL's ASCII int8multirange, not message bodies or search results. */
	visible: string;
}

/** One immutable entry per paged search on this endpoint, not one per cursor. */
export class SearchSnapshots {
	readonly #walks = new Map<string, Snapshot>();

	save(snapshot: Snapshot) {
		const now = Date.now();
		let bytes = snapshot.visible.length;
		if (snapshot.expires <= now || bytes > MAX_BYTES) throw notFound();
		for (const [id, walk] of this.#walks) {
			if (walk.expires <= now) this.#walks.delete(id);
			else bytes += walk.visible.length;
		}
		for (const [id, walk] of this.#walks) {
			if (this.#walks.size < MAX_WALKS && bytes <= MAX_BYTES) break;
			this.#walks.delete(id);
			bytes -= walk.visible.length;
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
