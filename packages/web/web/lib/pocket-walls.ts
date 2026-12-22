import type { PocketNote, PocketPage } from "../../src/api-types.ts";
import {
	comparePlaces,
	type Place,
	type PocketOrder,
} from "../../src/pocket/order.ts";
import { pending } from "./pocket-held.ts";
import { listedPlace, placeOf } from "./pocket-order.ts";
import { type Entry, type Paper, paperOf, type View } from "./pocket-paper.ts";

/**
 * How much of a wall this device knows: every note from the top down to `edge`, or all of them
 * where `next` is null. What it knows of further down, by a search, a task or another order, has
 * gaps between.
 */
interface Known {
	edge?: Place | undefined;
	next: string | null;
	/** What was saved up to then is known; the server's time. */
	asOf: string;
}
/** What the device has read of one view in one order. */
interface Listing {
	view: View;
	order: PocketOrder;
	state?: "loading" | "ready" | "failed" | undefined;
	known?: Known | undefined;
	running?: Promise<void> | undefined;
	/** The connection was away since this reading set out, so it can lack what was made meanwhile. */
	stale?: boolean;
}
/** Names a view: two that ask for the same papers are one. */
const listed = ({ archived = false, q = "" }: View, order: PocketOrder) =>
	`${order}${archived ? 1 : 0}${q.trim().toLowerCase()}`;

/** The most notes a page of the server holds. */
const MOST = "100";

/** The book the walls are read for. */
interface Reader {
	read(query: URLSearchParams): Promise<PocketPage>;
	take(note: PocketNote): void;
	/** A page came, or could not be read and is to be asked for again. */
	reached(): void;
	failed(): void;
	changed(): void;
}

/** How far each wall of the notebook has been read: the notes, the archive, and what a search finds. */
export class PocketWalls {
	readonly #listings = new Map<string, Listing>();
	#order: PocketOrder;
	constructor(
		private readonly book: Reader,
		order: PocketOrder,
	) {
		this.#order = order;
	}

	get order(): PocketOrder {
		return this.#order;
	}
	/** Turns every wall to another order. One that is wholly known is so in each. */
	sort(order: PocketOrder): void {
		for (const { view, state, known } of [...this.#listings.values()])
			if (known?.next === null)
				this.#listings.set(listed(view, order), {
					view,
					order,
					known,
					state: state === "ready" ? state : undefined,
				});
		this.#order = order;
	}

	#listing(view: View) {
		return this.#listings.get(listed(view, this.#order));
	}
	state(view: View): Listing["state"] {
		return this.#listing(view)?.state;
	}
	/** Whether there is more of a wall than it shows, also while its first page is on its way. */
	more(view: View): boolean {
		const { known, state } = this.#listing(view) ?? {};
		return known ? known.next !== null : state === "loading";
	}

	/** The papers of a wall in its order, no further down than it is known without a gap. What was
	 * written here is there in any case. */
	papers(entries: Iterable<Entry>, view: View): Paper[] {
		const order = this.#order;
		const compare = comparePlaces(order);
		const edge = this.#listing(view)?.known?.edge;
		const q = view.q?.trim().toLowerCase() ?? "";
		return [...entries]
			.filter(
				({ held }) =>
					held.archived === (view.archived ?? false) &&
					(!q ||
						held.words.title.toLowerCase().includes(q) ||
						held.words.body.toLowerCase().includes(q)),
			)
			.map((one) => ({ one, place: placeOf(order, one.held) }))
			.filter(
				({ one, place }) =>
					!edge || one.own || pending(one.held) || compare(place, edge) <= 0,
			)
			.sort((a, b) => compare(a.place, b.place))
			.map(({ one }) => paperOf(one));
	}

	/** Reads a wall's first page, or its `next`. A failure is the listing's state, not an error. */
	load({ next = false, ...view }: View & { next?: boolean } = {}) {
		const { book } = this;
		const order = this.#order;
		const key = listed(view, order);
		const old = this.#listings.get(key);
		if (old?.running) return old.running;
		const known = old?.known;
		if (next && !known?.next) return Promise.resolve();
		const listing: Listing = { view, order, state: "loading", known };
		listing.running = (
			next && known?.next
				? this.#further(listing, known.asOf, known.next)
				: this.#fromTop(listing)
		)
			.then(() => {
				listing.state = "ready";
				book.reached();
			})
			.catch(() => {
				listing.state = "failed";
				book.failed();
			})
			.finally(() => {
				listing.running = undefined;
				// A wall that could not be read is read from its top by the next try.
				if (listing.stale && listing.state === "ready") {
					if (order === this.#order) this.load(view);
					else this.#listings.delete(key);
				} else book.changed();
			});
		this.#listings.set(key, listing);
		book.changed();
		return listing.running;
	}

	async #page(
		{ view, order }: Listing,
		cursor?: string,
		limit?: string,
	): Promise<{ known: Omit<Known, "asOf">; notes: PocketNote[] }> {
		const { notes, next } = await this.book.read(
			new URLSearchParams({
				...(order !== "edited" && { order }),
				...(view.archived && { archived: "1" }),
				...(view.q?.trim() && { q: view.q.trim() }),
				...(cursor && { cursor }),
				...(limit && { limit }),
			}),
		);
		for (const note of notes) this.book.take(note);
		const last = notes.at(-1);
		return {
			notes,
			known: {
				next,
				edge: next && last ? listedPlace(order, last) : undefined,
			},
		};
	}
	async #further(listing: Listing, asOf: string, cursor: string) {
		const { known } = await this.#page(listing, cursor);
		listing.known = { ...known, asOf };
	}
	/**
	 * Reads a wall from the top, as far down as it was known before: what was made elsewhere while
	 * nobody told of it can stand anywhere in it. Until then the wall stays as it was.
	 */
	async #fromTop(listing: Listing) {
		const { known: before, order } = listing;
		let { known, notes } = await this.#page(listing);
		const asOf = notes.reduce(
			(newest, { updatedAt }) => (updatedAt > newest ? updatedAt : newest),
			before?.asOf ?? "",
		);
		while (before && known.next) {
			const { edge, next } = known;
			if (before.edge && edge && comparePlaces(order)(edge, before.edge) >= 0)
				break;
			// By edit, what comes after a note of then has not changed since either.
			const last = notes.at(-1);
			if (
				order === "edited" &&
				last &&
				!last.pinned &&
				last.updatedAt <= before.asOf
			) {
				known = before;
				break;
			}
			({ known, notes } = await this.#page(listing, next, MOST));
		}
		listing.known = { ...known, asOf };
	}

	/** Reads the walls that could not be read; a search is the person's to ask for again. */
	retry(): void {
		for (const { state, view, order } of [...this.#listings.values()])
			if (state === "failed" && order === this.#order && !view.q?.trim())
				this.load(view);
	}
	/** Reads both walls again where they were read. Other orders wait until they are next shown. */
	again(): void {
		for (const [key, listing] of this.#listings) {
			const { order, view, running } = listing;
			if (order !== this.#order) this.#listings.delete(key);
			else if (view.q?.trim()) continue;
			else if (running) listing.stale = true;
			else this.load(view);
		}
	}
}
