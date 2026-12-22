import type { PocketNote } from "../../src/api-types.ts";
import { DeviceCopies } from "./pocket-copies.ts";
import { Earlier } from "./pocket-earlier.ts";
import { arrive, type Held, known, pending, received } from "./pocket-held.ts";
import { beside, together } from "./pocket-join.ts";
import { JOT } from "./pocket-jot.ts";
import type { Entry } from "./pocket-paper.ts";

/** The notes a page keeps on the device while they wait for the server or a choice of words. */
export class PocketDrafts {
	readonly #copies: DeviceCopies<Held>;
	readonly #earlier = new WeakMap<Held, Earlier>();
	constructor(owner: string, storage: Storage | undefined) {
		this.#copies = new DeviceCopies(owner, storage);
	}

	/** The notes this device holds a copy of, whichever page wrote it. */
	names(): string[] {
		return this.#copies.names().filter((name) => name !== JOT);
	}

	read(id: string): Held | undefined {
		const held = together(this.#copies.read(id));
		if (held) this.#kept(held);
		return held;
	}

	#kept(held: Held) {
		if (!pending(held)) {
			this.#copies.drop(held.id);
			this.#earlier.delete(held);
		} else if (!beside(held)) {
			const earlier = this.#earlier.get(held) ?? new Earlier();
			earlier.keep(held.words);
			this.#earlier.set(held, earlier);
		}
	}

	/** The copy goes once the server has everything. */
	keep(one: Entry): void {
		const { held } = one;
		// The person can write on before we hear of a choice in another tab. Keep the new words,
		// not the old alternatives: any that still wait are in the copies that took their place.
		if (one.kept && held.others && this.#copies.lost(held.id))
			held.others = undefined;
		one.kept = !pending(held) || this.#copies.keep(held.id, held);
		if (one.kept) this.#kept(held);
	}

	take(one: Entry, note: PocketNote): boolean {
		if (one.kept && beside(one.held)) {
			if (one.composing) return false;
			// A page that settled the choice replaced our copies, or dropped them once saved.
			// Read what stands now, as a fresh page would. Never replace words kept only here.
			if (this.#copies.lost(note.id)) {
				const last = known(one.held);
				if (last && last.version > note.version) note = last;
				one.held = this.read(note.id) ?? received(note);
			}
		}
		const { held } = one;
		const newer = note.version > (known(held)?.version ?? 0);
		const earlier = newer && this.#earlier.get(held)?.take(note);
		const taken = arrive(held, note, one.composing, earlier);
		if (taken && newer && !earlier) this.#earlier.delete(held);
		// Reading an unchanged wall must not replace the copies another page is choosing between.
		if (taken && (newer || !one.kept)) this.keep(one);
		return taken;
	}
}
