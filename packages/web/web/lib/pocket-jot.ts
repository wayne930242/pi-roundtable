import { DeviceCopies } from "./pocket-copies.ts";

/** What the box's words are kept under on the device; a note's are under its id. */
export const JOT = "jot";
/** What says which of them became a note. */
const USED = `${JOT}-used`;
/** The pages that still show a thought hear of its note soon, so the last few are enough. */
const MOST_USED = 100;
/** How many ids a thought carries: each rest of a long typing adds one. */
const MOST_IDS = 20;

/** A thought of the box. */
interface Thought {
	text: string;
	/**
	 * Its own id, which its note gets, so two pages that make a note of the same thought make one;
	 * then the ids of the thoughts it holds. Other words are another thought.
	 */
	ids: string[];
}
/** Whether a text has another in it, as one does that was written on after it or joined to it. */
const holds = (text: string, other: string) =>
	`\n${text}`.includes(`\n${other}`);

/**
 * What is typed and not a note yet. It stays while the box it stands in comes and goes. A page
 * leaves it on the device when the typing rests and when it goes out of view, for the browser may
 * drop the page there without a word; the next page has it in its box again. Words leave a box by
 * what the person does in it, or once a note is known that was made of them: a copy that is only
 * gone from the device can have been cleared elsewhere, and says nothing about this box.
 */
export class Jot {
	/** False once the device had no room for the words that stand here, or no login to keep them for. */
	kept = true;
	#text: string;
	/** What this page left on the device, or found there. */
	#left: Thought[];
	/** Which characters were typed before the login had its mark ("1"): they stay off the device. */
	#old: string;
	#rest: ReturnType<typeof setTimeout> | undefined;
	readonly #device: DeviceCopies<Thought | string>;
	constructor(
		owner: string,
		storage: Storage | undefined,
		private readonly quiet: number,
		private readonly changed: () => void,
		/** Whether the notebook has the note of this id. */
		private readonly noted: (id: string) => boolean,
	) {
		this.#device = new DeviceCopies(owner, storage);
		this.#left = this.#found();
		this.#text = this.#words();
		this.#old = "0".repeat(this.#text.length);
	}

	get text(): string {
		return this.#text;
	}
	set text(next: string) {
		this.#put(next);
		clearTimeout(this.#rest);
		this.#rest = setTimeout(() => this.#keep(), this.quiet);
	}
	/** Changes the words, and keeps track of which of them were here before the login had its mark. */
	#put(next: string) {
		const last = this.#text;
		const shorter = Math.min(last.length, next.length);
		let from = 0;
		while (from < shorter && last[from] === next[from]) from += 1;
		let tail = 0;
		while (tail < shorter - from && last.at(-tail - 1) === next.at(-tail - 1))
			tail += 1;
		this.#old =
			this.#old.slice(0, from) +
			"0".repeat(next.length - tail - from) +
			this.#old.slice(last.length - tail);
		this.#text = next;
	}

	/** Whether words from before the login are among these. One letter alone says nothing of them. */
	get old(): boolean {
		return this.#old.replaceAll("0", "").length > 1;
	}
	/** The id its note gets: only words that are as they were left have one. */
	get id(): string | undefined {
		return this.#whole && this.#left.length === 1
			? this.#left[0]?.ids[0]
			: undefined;
	}

	#words(): string {
		return this.#left.map(({ text }) => text).join("\n");
	}
	/** Whether the box reads just as this page left or found it. */
	get #whole(): boolean {
		return this.#left.length > 0 && this.#text === this.#words();
	}

	/** What other pages left, each text once. */
	#found(except?: string): Thought[] {
		const found = new Map<string, Thought>();
		for (const copy of this.#device.read(JOT)) {
			const { text, ids } =
				typeof copy === "string"
					? { text: copy, ids: [crypto.randomUUID()] }
					: copy;
			if (text === except) continue;
			const same = found.get(text)?.ids ?? [];
			found.set(text, { text, ids: [...new Set([...same, ...ids])] });
		}
		return [...found.values()];
	}

	/** Leaves the words on the device, in the place of what this page left there before. */
	#keep(): void {
		clearTimeout(this.#rest);
		const { text } = this;
		const empty = !text.trim();
		if (empty) {
			this.#device.drop(JOT);
			this.#left = [];
		}
		const thought = empty || this.old ? undefined : this.#join();
		const kept =
			empty ||
			(!!thought &&
				(this.#device.keep(JOT, thought) ||
					// The words alone need less room.
					this.#device.keep(JOT, thought.text)));
		if (kept && thought) this.#left = [thought];
		if (kept === this.kept) return;
		this.kept = kept;
		this.changed();
	}
	/** The ids of the thoughts of the device that these words still hold. */
	#held(): string[] {
		return this.#left.flatMap(({ text, ids }) =>
			holds(this.#text, text) ? ids : [],
		);
	}
	/** What stands here as one thought: the one it was, or a new one. */
	#join(): Thought {
		const { text } = this;
		const [only, ...more] = this.#left;
		if (only && !more.length && only.text === text) return only;
		return {
			text,
			ids: [crypto.randomUUID(), ...this.#held()].slice(0, MOST_IDS),
		};
	}

	/** The page goes out of view. */
	leave(): void {
		this.back();
		this.#keep();
	}

	/** The page is in view again. Another one may have made a note of what this one left, or written on. */
	back(): void {
		if (!this.#whole || this.#device.stands(JOT)) return;
		const used = this.#device.shared<string[]>(USED) ?? [];
		const there = this.#device
			.read(JOT, true)
			.map((one) => (typeof one === "string" ? one : one.text));
		const own = this.#left.filter(({ text, ids: [id = ""] }) => {
			if (used.includes(id) || this.noted(id)) return false;
			// A page that joined these words to others, or wrote on after them, has them still.
			return !there.some((one) => holds(one, text));
		});
		const gone = this.#left.flatMap(({ ids }) => ids);
		if (own.length === this.#left.length) {
			// They are on the device no longer, so they go back there.
			this.text = this.#text;
			return;
		}
		if (own.length) {
			this.#left = own;
			this.text = this.#words();
		} else {
			clearTimeout(this.#rest);
			this.#left = this.#found();
			this.#text = this.#words();
			this.#old = "0".repeat(this.#text.length);
			this.kept = true;
		}
		this.#tell(used.filter((id) => !gone.includes(id)));
		this.changed();
	}

	/** Says which thoughts are notes now, for the pages that still show them. */
	#tell(used: string[]) {
		this.#device.share(
			USED,
			used.length ? used.slice(0, MOST_USED) : undefined,
		);
	}

	/** Takes in what other pages left, for a login that ends takes it off the device. */
	gather(): void {
		this.back();
		const more = this.#found(this.#text);
		if (!more.length) return;
		const texts = more.map(({ text }) => text);
		this.#put((this.#text.trim() ? [this.#text, ...texts] : texts).join("\n"));
	}

	/** The words are a note now. */
	clear(): void {
		clearTimeout(this.#rest);
		const made = this.#held();
		this.#device.drop(JOT);
		if (made.length)
			this.#tell([...made, ...(this.#device.shared<string[]>(USED) ?? [])]);
		this.#left = [];
		this.#text = this.#old = "";
		this.kept = true;
		this.changed();
	}

	/**
	 * The login has a mark, perhaps another one than before. A logout can have come between, unless
	 * the words still stand on the device as they were left; else they stay off it from now on.
	 */
	renew(): void {
		if (!this.#device.renew()) return;
		const stands = this.#device.stands(JOT);
		if (!this.#text.trim() || (stands && this.#whole)) return;
		this.#old = "1".repeat(this.#text.length);
		this.kept = false;
	}

	/** Nothing more is written; what the page left stays on the device. */
	close(): void {
		clearTimeout(this.#rest);
	}
}
