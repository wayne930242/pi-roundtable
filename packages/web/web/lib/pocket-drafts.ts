import type { PocketNote } from "../../src/api-types.ts";
import { DeviceCopies } from "./pocket-copies.ts";
import { arrive, type Held, pending } from "./pocket-held.ts";
import { together } from "./pocket-join.ts";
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
		const waits = pending(held);
		one.kept = !waits || this.#copies.keep(held.id, held);
		if (!waits) this.#copies.drop(held.id);
	}

	take(one: Entry, note: PocketNote): boolean {
		return arrive(one.held, note, one.composing);
	}
}
