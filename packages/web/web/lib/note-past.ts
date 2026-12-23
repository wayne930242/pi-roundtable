import type { PocketAct, PocketActsPage } from "../../src/api-types.ts";
import { translate as t } from "./messages.ts";
import { ActDesk, type Loaded } from "./note-acts.ts";
import { didOf, type NoteDeed } from "./pocket-acts.ts";
import type { PocketBook } from "./pocket-book.ts";

// What knights did with one note, wherever they did it: the list in the open note.

/** How many of them are read at a time. */
const PAGE = 20;

export class PastDesk extends ActDesk {
	readonly #note: string;
	/** How many the person asked for. */
	#wanted = PAGE;
	/** There are earlier ones than those here. */
	more = false;

	constructor(book: PocketBook, note: string) {
		super(book);
		this.#note = note;
		this.read();
	}

	/** Each act by itself, the newest first. */
	get deeds(): NoteDeed[] {
		return [...this.acts.values()].map((act) => ({
			note: act.note,
			acts: [act],
			newest: true,
		}));
	}
	/** Earlier ones are on their way. */
	get reading(): boolean {
		return this.more && this.acts.size < this.#wanted;
	}
	/** Another knight may have written there since, and not the person. */
	override get rewritten(): string {
		return t(
			"This paragraph was changed again since, so it was left as it is.",
		);
	}

	older(): void {
		this.#wanted = this.acts.size + PAGE;
		this.changed();
		this.read();
	}

	protected override concerns(notes: readonly string[]): boolean {
		return notes.includes(this.#note);
	}
	protected async load(): Promise<Loaded> {
		const acts: PocketAct[] = [];
		let next: string | null = null;
		do {
			const page: PocketActsPage = await this.page({
				note: this.#note,
				limit: String(PAGE),
				...(next && { cursor: next }),
			});
			acts.push(...page.acts);
			next = page.next;
		} while (next && acts.length < this.#wanted && this.isOpen);
		return {
			acts,
			keep: () => {
				this.more = next !== null;
			},
		};
	}

	/** Asks how the pins were left, which the list of the acts does not say. */
	fetch(): void {
		const pins = [...this.acts.values()].filter(
			(act) => didOf([act], true) === "pin" && !this.changes.has(act.id),
		);
		if (pins.length)
			void this.texts(pins.map(({ id }) => id)).catch(() => undefined);
	}
}
