import type { PocketNote, PocketPage } from "../../src/api-types.ts";
import type { View } from "./pocket-paper.ts";

/** What the device has read of one view. */
interface Listing {
	view: View;
	state: "loading" | "ready" | "failed";
	next: string | null;
	running?: Promise<void> | undefined;
}
/** Names a view: two that ask for the same papers are one. */
const listed = ({ archived = false, q = "" }: View): string =>
	`${archived ? 1 : 0}${q.trim().toLowerCase()}`;

/** The book the walls are read for. */
interface Reader {
	read(query: URLSearchParams): Promise<PocketPage>;
	knows(id: string): boolean;
	take(note: PocketNote): void;
	/** A page came, or could not be read and is to be asked for again. */
	reached(): void;
	failed(): void;
	changed(): void;
}

/** How far each wall of the notebook has been read: the notes, the archive, and what a search finds. */
export class PocketWalls {
	readonly #listings = new Map<string, Listing>();
	constructor(private readonly book: Reader) {}

	state(view: View): Listing["state"] | undefined {
		return this.#listings.get(listed(view))?.state;
	}
	more(view: View): boolean {
		return (this.#listings.get(listed(view))?.next ?? null) !== null;
	}

	/** Reads a wall's first page, or its `next`. A failure is the listing's state, not an error. */
	load({ next = false, ...view }: View & { next?: boolean } = {}) {
		const { book } = this;
		const key = listed(view);
		const old = this.#listings.get(key);
		if (old?.running) return old.running;
		const cursor = next ? old?.next : undefined;
		if (next && !cursor) return Promise.resolve();
		const listing: Listing = {
			view,
			state: "loading",
			next: old?.next ?? null,
		};
		const query = new URLSearchParams({
			...(view.archived && { archived: "1" }),
			...(view.q?.trim() && { q: view.q.trim() }),
			...(cursor && { cursor }),
		});
		listing.running = book
			.read(query)
			.then((page) => {
				const last = page.notes.at(-1);
				// Read again, a first page that ends in a paper known before leaves no gap behind it.
				if (next || old?.state !== "ready" || !last || !book.knows(last.id))
					listing.next = page.next;
				for (const note of page.notes) book.take(note);
				listing.state = "ready";
				book.reached();
			})
			.catch(() => {
				listing.state = "failed";
				book.failed();
			})
			.finally(() => {
				listing.running = undefined;
				book.changed();
			});
		this.#listings.set(key, listing);
		book.changed();
		return listing.running;
	}

	/** Reads the walls that could not be read; a search is the person's to ask for again. */
	retry(): void {
		for (const { state, view } of this.#listings.values())
			if (state === "failed" && !view.q) this.load(view);
	}
	/** Reads the first wall again, where it was read. */
	again(): void {
		if (this.#listings.has(listed({}))) this.load();
	}
}
