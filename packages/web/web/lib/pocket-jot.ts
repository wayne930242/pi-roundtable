import { DeviceCopies } from "./pocket-copies.ts";

/** What the box's words are kept under on the device; a note's are under its id. */
export const JOT = "jot";

/**
 * What is typed and not a note yet. It stays while the box it stands in comes and goes. A page that
 * goes out of view leaves it on the device, for the browser may drop the page there without a word;
 * the next page has it in its box again.
 */
export class Jot {
	text: string;
	/** False once the device had no room for the words that stand here. */
	kept = true;
	/** What this page left on the device, or found there. */
	#left: string;
	readonly #device: DeviceCopies<string>;
	constructor(
		owner: string,
		storage: Storage | undefined,
		private readonly changed: () => void,
	) {
		this.#device = new DeviceCopies(owner, storage);
		this.text = this.#left = this.#found();
	}

	/** What other pages left, each text once. */
	#found(except?: string): string {
		const texts = new Set(this.#device.read(JOT));
		if (except !== undefined) texts.delete(except);
		return [...texts].join("\n");
	}

	/** The page goes out of view. */
	leave(): void {
		this.back();
		const empty = !this.text.trim();
		if (empty) this.#device.drop(JOT);
		const kept = empty || this.#device.keep(JOT, this.text);
		if (kept) this.#left = this.text;
		if (kept !== this.kept) {
			this.kept = kept;
			this.changed();
		}
	}

	/** The page is in view again. Another one may have used what this one left, or written on. */
	back(): void {
		if (this.text !== this.#left || !this.#device.lost(JOT)) return;
		this.text = this.#left = this.#found();
		this.kept = true;
		this.changed();
	}

	/** Takes in what other pages left, for a login that ends takes it off the device. */
	gather(): void {
		this.back();
		const more = this.#found(this.text);
		if (more) this.text = this.text.trim() ? `${this.text}\n${more}` : more;
	}

	/** The words are a note now. */
	clear(): void {
		this.text = this.#left = "";
		this.kept = true;
		this.#device.drop(JOT);
		this.changed();
	}
}
