import { firstWords } from "./preview.ts";

// The orders of the wall. The server pages in them and the page sorts what it knows by them, with
// notes the server does not have yet among the others, so both take a note's place from here.

export const POCKET_ORDERS = ["edited", "created", "title"] as const;
/** `edited` and `created` begin with the newest note, `title` with the first in the alphabet. */
export type PocketOrder = (typeof POCKET_ORDERS)[number];

/** Where a note stands in an order. */
export interface Place {
	pinned: boolean;
	/** The time the order goes by, or the `titleKey`. */
	key: string;
	id: string;
}

const KEY_SIGNS = 200;

/**
 * What a note is sorted by in the order of titles: its title, or else the first words its card
 * shows, without regard to case, width and runs of space. The server stores it with the note, so
 * a change here needs a migration that writes the stored ones again.
 */
export function titleKey({ title, body }: { title: string; body: string }) {
	const words = (title.trim() || firstWords(body))
		.normalize("NFKC")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
	return [...words].slice(0, KEY_SIGNS).join("");
}

/** Compares by code point, as PostgreSQL's collation "C" does; `<` would put the signs beyond U+FFFF too early. */
function byCodePoint(a: string, b: string): number {
	const shorter = Math.min(a.length, b.length);
	for (let at = 0; at < shorter; at += 1)
		if (a[at] !== b[at])
			return (a.codePointAt(at) ?? 0) - (b.codePointAt(at) ?? 0);
	return a.length - b.length;
}

/** Pinned notes come first in every order, and the id parts notes of one key, so no two share a place. */
export function comparePlaces(order: PocketOrder) {
	const way = order === "title" ? 1 : -1;
	return (a: Place, b: Place): number =>
		Number(b.pinned) - Number(a.pinned) ||
		way * (byCodePoint(a.key, b.key) || byCodePoint(a.id, b.id));
}
