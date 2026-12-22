import type { PocketNote } from "../../src/api-types.ts";
import { DeviceCopies } from "./pocket-copies.ts";
import { arrive, type Held, known, pending, received } from "./pocket-held.ts";
import { beside, together } from "./pocket-join.ts";
import { JOT } from "./pocket-jot.ts";
import type { Entry } from "./pocket-paper.ts";

/** The notes a page keeps on the device while they wait for the server or a choice of words. */
export class PocketDrafts {
	readonly #copies: DeviceCopies<Held>;
	constructor(owner: string, storage: Storage | undefined) {
		this.#copies = new DeviceCopies(owner, storage);
	}

	/** The notes this device holds a copy of, whichever page wrote it. */
	names(): string[] {
		return this.#copies.names().filter((name) => name !== JOT);
	}

	read(id: string): Held | undefined {
		const held = together(this.#copies.read(id));
		if (held && !pending(held)) this.#copies.drop(id);
		return held;
	}

	/** The copy goes once the server has everything. */
	keep(one: Entry): void {
		const { held } = one;
		// The person can write on before we hear of a choice in another tab. Keep the new words,
		// not the old alternatives: any that still wait are in the copies that took their place.
		if (one.kept && held.others && this.#copies.lost(held.id))
			held.others = undefined;
		const waits = pending(held);
		one.kept = !waits || this.#copies.keep(held.id, held);
		if (!waits) this.#copies.drop(held.id);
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
		return arrive(one.held, note, one.composing);
	}
}
