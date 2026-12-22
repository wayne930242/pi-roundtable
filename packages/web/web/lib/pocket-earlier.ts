import { sameWords } from "./pocket-held.ts";
import type { Words } from "./pocket-merge.ts";

/** How to get back the words before one edit. Only the part the edit took away needs keeping. */
interface Before extends Omit<Words, "body"> {
	from: number;
	to: number;
	was: string;
}

/**
 * Another page can send any copy it read while this one went on typing. Remember the exact words
 * until the server has them, without keeping a whole note for every keystroke. The trail belongs
 * only to this page: it is neither written to the device nor sent with the note. A text that another
 * device happens to save word for word as an earlier one here counts as this page's own, so what was
 * typed after it takes its place without a question: that is accepted.
 */
export class Earlier {
	readonly #edits: Before[] = [];
	#last: Words | undefined;

	keep(next: Words): void {
		const last = this.#last;
		this.#last = next;
		if (!last || sameWords(last, next)) return;
		const { title, color, pinned, body } = last;
		const now = next.body;
		const shorter = Math.min(body.length, now.length);
		let from = 0;
		while (from < shorter && body[from] === now[from]) from += 1;
		let tail = 0;
		while (tail < shorter - from && body.at(-tail - 1) === now.at(-tail - 1))
			tail += 1;
		this.#edits.push({
			title,
			color,
			pinned,
			from,
			to: now.length - tail,
			was: body.slice(from, body.length - tail),
		});
	}

	/** A match leaves only the later edits to hear about. */
	take(note: Words): boolean {
		let words = this.#last;
		if (!words) return false;
		let at = this.#edits.length;
		while (!sameWords(words, note)) {
			const before = this.#edits[--at];
			if (!before) return false;
			const { from, to, was, title, color, pinned } = before;
			const body: string =
				words.body.slice(0, from) + was + words.body.slice(to);
			words = { title, color, pinned, body };
		}
		this.#edits.splice(0, at + 1);
		return true;
	}
}
