import type { PocketNote } from "../../src/api-types.ts";
import { mergeWords, type Words } from "./pocket-merge.ts";

/** A note as this device holds it: the person's words, and what the server is known to have. */
export interface Held {
	id: string;
	/** When it was written here; it orders what waits to be sent. */
	at: string;
	words: Words;
	archived: boolean;
	/** The server's note the words grew from; none until the server has the note. */
	base?: PocketNote | undefined;
	/** What went out and was never answered. It is sent again word for word, so the server's note is
	 * known as this device's own when it had arrived after all. */
	sent?: Words | undefined;
	/** The server's note whose words cannot be merged with these; the person chooses. */
	theirs?: PocketNote | undefined;
	/** What other pages of this device wrote on the note that cannot be merged with these words, each
	 * as its page had it (`pocket-join.ts`); the person chooses between them too. */
	others?: Held[] | undefined;
}

export type Step =
	| { method: "PUT"; body: Words }
	| { method: "PATCH"; body: Partial<Words> & { version: number } }
	| { method: "POST"; action: "archive" | "restore" };

export const wordsOf = ({ title, body, color, pinned }: Words): Words => ({
	title,
	body,
	color,
	pinned,
});
export const sameWords = (a: Words, b: Words): boolean =>
	a.title === b.title &&
	a.body === b.body &&
	a.color === b.color &&
	a.pinned === b.pinned;

/** A note just as the server has it. */
export const received = (note: PocketNote): Held => ({
	id: note.id,
	at: note.updatedAt,
	words: wordsOf(note),
	archived: note.archivedAt !== null,
	base: note,
});

/** The newest note of the server this device has read. */
export const known = (held: Held): PocketNote | undefined =>
	held.theirs ?? held.base;
/** Whether the server has the note in the archive. */
export const filed = (note: PocketNote | undefined): boolean =>
	(note?.archivedAt ?? null) !== null;

/** Only what changed goes out, so a colour cannot touch the bytes of the text. */
function changes(base: Words, next: Words): Partial<Words> {
	return {
		...(next.title !== base.title && { title: next.title }),
		...(next.body !== base.body && { body: next.body }),
		...(next.color !== base.color && { color: next.color }),
		...(next.pinned !== base.pinned && { pinned: next.pinned }),
	};
}

/** The next request that brings the server up to this device, or none. */
export function nextStep(held: Held): Step | undefined {
	const { base, theirs, others, words, sent } = held;
	if (!theirs && !others) {
		const next = sent ?? words;
		if (!base) return { method: "PUT", body: next };
		if (!sameWords(base, next))
			return {
				method: "PATCH",
				body: { version: base.version, ...changes(base, next) },
			};
	}
	const note = known(held);
	if (note && held.archived !== filed(note))
		return { method: "POST", action: held.archived ? "archive" : "restore" };
	return undefined;
}

/** Whether the device holds something the server is not known to have. */
export const pending = (held: Held): boolean =>
	held.theirs !== undefined ||
	held.others !== undefined ||
	held.sent !== undefined ||
	nextStep(held) !== undefined;

/**
 * Takes in a note of the server. False, with nothing changed, when it would change the words while
 * the person composes one: it is to be given again after.
 */
export function arrive(
	held: Held,
	note: PocketNote,
	composing = false,
	earlier = false,
): boolean {
	const last = known(held);
	if (last && note.version <= last.version) {
		// A task or a suggestion moves without a new version of its note.
		if (note.version === last.version) {
			if (held.theirs) held.theirs = note;
			else held.base = note;
		}
		return true;
	}
	const { words, sent } = held;
	const from = held.base ?? sent;
	const merged =
		earlier || (sent && sameWords(sent, note))
			? words
			: from
				? mergeWords(from, words, note)
				: sameWords(words, note)
					? words
					: undefined;
	if (composing && merged && !sameWords(merged, words)) return false;
	// An archive asked for here stands; else the note is where the server has it.
	if (held.archived === filed(last)) held.archived = filed(note);
	held.sent = undefined;
	if (merged) {
		held.words = merged;
		held.base = note;
		held.theirs = undefined;
	} else held.theirs = note;
	return true;
}
