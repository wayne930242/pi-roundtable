import {
	keyOf,
	keysOf,
	local,
	noteLogin,
	SPACES,
} from "../lib/pocket-device.ts";

/**
 * What one login keeps of its Spaces on this device: words not saved yet, and the page it was at.
 * The rules are the notebook's (`lib/pocket-device.ts`): another login, or none, drops all of it, and
 * a page that outlives its login neither reads nor writes any more.
 */
export class Device {
	#active: ReturnType<typeof noteLogin>;
	constructor(
		private readonly owner: string,
		private readonly storage = local(),
	) {
		this.#active = noteLogin(owner, storage);
	}

	/** Goes on under the mark its login has now, once two pages that signed in together have settled on one. */
	renew(): void {
		if (!this.#active(true)) this.#active = noteLogin(this.owner, this.storage);
	}

	get(name: string): unknown {
		if (!this.#active()) return undefined;
		try {
			return JSON.parse(this.storage?.getItem(this.#key(name)) ?? "null");
		} catch {
			return undefined;
		}
	}

	/** Keeps a value; without one the name is let go. A full device keeps nothing, and the page still does. */
	put(name: string, value: unknown): void {
		if (!this.#active(true)) return;
		try {
			if (value === undefined) this.storage?.removeItem(this.#key(name));
			else this.storage?.setItem(this.#key(name), JSON.stringify(value));
		} catch {
			// No room left on the device.
		}
	}

	/** Nothing is kept under this name any more. While its login cannot be told, that is not known. */
	gone(name: string): boolean {
		return this.#active() && this.storage?.getItem(this.#key(name)) === null;
	}

	/** The names something is kept under that begin so; all of them for an empty start. */
	names(start: string): string[] {
		if (!this.storage || !this.#active()) return [];
		const own = this.#key("");
		return keysOf(this.storage).flatMap((key) =>
			key.startsWith(own + start) ? [key.slice(own.length)] : [],
		);
	}

	#key(name: string): string {
		return keyOf(this.owner, name, SPACES);
	}
}
