import { notFound } from "./api-http.ts";

// Bound both the number of walks and their combined storage. Each generation
// is a fixed-size digest of team, room and birth, never a name or a result row.
const MAX_WALKS = 256;
const MAX_GENERATIONS = 65_536;

interface Snapshot {
	generations: ReadonlySet<string>;
	expires: number;
}

/** One entry per paged search, reused without extending its lifetime. */
export class ReceiverSnapshots {
	readonly #walks = new Map<string, Snapshot>();

	save(generations: ReadonlySet<string>, expires: number) {
		const now = Date.now();
		if (expires <= now || generations.size > MAX_GENERATIONS) throw notFound();
		let total = generations.size;
		for (const [id, walk] of this.#walks) {
			if (walk.expires <= now) this.#walks.delete(id);
			else total += walk.generations.size;
		}
		for (const [id, walk] of this.#walks) {
			if (this.#walks.size < MAX_WALKS && total <= MAX_GENERATIONS) break;
			this.#walks.delete(id);
			total -= walk.generations.size;
		}
		const id = crypto.randomUUID();
		this.#walks.set(id, { generations, expires });
		return id;
	}

	read(id: string) {
		const walk = this.#walks.get(id);
		if (!walk || walk.expires <= Date.now()) {
			this.#walks.delete(id);
			throw notFound();
		}
		return walk.generations;
	}
}
