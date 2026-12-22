import {
	arrive,
	filed,
	type Held,
	known,
	pending,
	sameWords,
	wordsOf,
} from "./pocket-held.ts";
import { mergeWords, type Words } from "./pocket-merge.ts";

// Pages of one device can each have written on a note while the server was out of reach, or were gone
// before it had their words. Their copies are brought together here: in one text where that can be
// done, else side by side until the person chooses.

/** The last words both are known to have grown from. A page that read the copy of another has what that one sent. */
function origin(a: Held, b: Held): Words | undefined {
	const past = ({ words, sent }: Held) => (sent ? [words, sent] : [words]);
	const theirs = past(b);
	return (
		past(a).find((one) => theirs.some((other) => sameWords(one, other))) ??
		(a.base?.version === b.base?.version ? a.base : undefined)
	);
}

/** Two copies of a note that know the same note of the server, as one; nothing where both changed the same words. */
function join(a: Held, b: Held): Held | undefined {
	const from = origin(a, b);
	const words = from && mergeWords(from, a.words, b.words);
	if (!words) return undefined;
	return {
		...(a.theirs ? b : a),
		at: a.at < b.at ? a.at : b.at,
		words,
		archived: a.archived === filed(known(a)) ? b.archived : a.archived,
		sent: a.sent ?? b.sent,
	};
}

/** Puts a copy with the texts that are there: in the first it can be merged with, else as one more. */
function put(texts: Held[], one: Held): void {
	for (const [at, text] of texts.entries()) {
		const joined = join(text, one);
		if (!joined) continue;
		texts[at] = joined;
		return;
	}
	texts.push(one);
}

/** All that this device has of a note, as one: what cannot be merged with the first copy is among its `others`. */
export function together(copies: readonly Held[]): Held | undefined {
	const all = copies.flatMap(({ others = [], ...own }): Held[] => [
		own,
		...others.map((one) => ({ ...one })),
	]);
	const newest = all
		.map(known)
		.reduce(
			(last, note) =>
				last && last.version >= (note?.version ?? 0) ? last : note,
			undefined,
		);
	if (newest) for (const one of all) arrive(one, newest);
	const texts: Held[] = [];
	// What the server has in full is no text of its own.
	for (const one of all) if (pending(one)) put(texts, one);
	const [first = all[0], ...others] = texts;
	return first && others.length ? { ...first, others } : first;
}

/** What a note's text stands beside until the person chooses: the server's first, then another page's. */
export const beside = ({ theirs, others }: Held): Words | undefined =>
	theirs ?? others?.[0]?.words;

/** The note once the person chose between its words and those beside them. */
export function chosen(held: Held, which: "mine" | "theirs"): Held {
	const { theirs, others = [], ...own } = held;
	let next: Held = own;
	let rest = others;
	if (theirs)
		next = {
			...own,
			base: theirs,
			words: which === "mine" ? own.words : wordsOf(theirs),
		};
	else {
		const [other, ...more] = others;
		rest = more;
		if (other && which === "theirs") {
			next = { ...other };
			const note = known(own);
			if (note) arrive(next, note);
			next.archived = own.archived;
		}
	}
	return together([next, ...rest]) ?? next;
}
