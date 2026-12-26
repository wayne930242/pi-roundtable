import { keyOf, keysOf, local, noteLogin } from "./pocket-device.ts";

/**
 * What one page keeps on the device under a name, such as a note's id. Two pages can keep something
 * under the same name: the first has the plain key, and one that finds there what it never read
 * writes beside it, under a key with a name of its own. So no page writes over, or drops, words it
 * does not know. The page that reads several copies stands for all of them from then on: what it
 * keeps next holds the words of each, and takes their place.
 */
export class DeviceCopies<T> {
	/** What this page last read or wrote under a name, by the key it is at. */
	readonly #seen = new Map<string, Map<string, string>>();
	#active: ReturnType<typeof noteLogin>;
	constructor(
		private readonly owner: string,
		private readonly storage = local(),
		/** What the keys begin with: the notebook's own, unless another place keeps its words the same way. */
		private readonly prefix?: string,
	) {
		this.#active = noteLogin(owner, storage);
	}

	/** Cut off delayed writes before clearing the keys, even on a full device with no login mark. */
	close(): void {
		this.#active = () => false;
		this.#seen.clear();
	}

	#key(name = ""): string {
		return keyOf(this.owner, name, this.prefix);
	}

	/** Goes on under the mark its login has now; false when that is the one it had. */
	renew(): boolean {
		if (this.#active(true)) return false;
		this.#active = noteLogin(this.owner, this.storage);
		return true;
	}

	/**
	 * Whether what this page kept or read is still there as it was. A logout takes it away, so none
	 * came between. What does not stand is not this page's any more.
	 */
	stands(name: string): boolean {
		const { size } = this.#seen.get(name) ?? { size: 0 };
		return size > 0 && !this.lost(name) && this.#active();
	}

	/** The names something is kept under, whichever page wrote it. */
	names(): string[] {
		if (!this.#active()) return [];
		const own = this.#key();
		const names = (this.storage ? keysOf(this.storage) : []).flatMap((key) =>
			key.startsWith(own) ? (key.slice(own.length).split(":", 1)[0] ?? []) : [],
		);
		return [...new Set(names)];
	}

	/** The copies under a name that this page does not stand for yet, the plain one first; `only` to look at them. */
	read(name: string, only = false): T[] {
		const { storage } = this;
		const plain = this.#key(name);
		const seen = this.#seen.get(name) ?? new Map<string, string>();
		this.#seen.set(name, seen);
		if (!storage || !this.#active()) return [];
		return keysOf(storage)
			.filter((key) => key === plain || key.startsWith(`${plain}:`))
			.sort()
			.flatMap((key) => {
				const text = storage.getItem(key) ?? "";
				if (seen.get(key) === text) return [];
				try {
					const copy: T = JSON.parse(text);
					if (!only) seen.set(key, text);
					return [copy];
				} catch {
					storage.removeItem(key);
					return [];
				}
			});
	}

	/** The keys of what this page stands for, without those another page wrote to or dropped since. */
	#own(name: string): string[] {
		return [...(this.#seen.get(name) ?? [])].flatMap(([key, text]) =>
			this.storage?.getItem(key) === text ? [key] : [],
		);
	}

	/** Whether another page wrote to, or dropped, some of what this page stood for: it stands for none of it then. */
	lost(name: string): boolean {
		// A logout is no choice about the words still on screen.
		if (!this.#active()) return false;
		const whole = this.#own(name).length === (this.#seen.get(name)?.size ?? 0);
		if (!whole) this.#seen.delete(name);
		return !whole;
	}

	/** Keeps a copy in the place of what this page stands for; false when the device has no room for it. */
	keep(name: string, copy: T): boolean {
		const { storage } = this;
		if (!storage || !this.#active(true)) return false;
		const text = JSON.stringify(copy);
		const plain = this.#key(name);
		const [
			// Never a key used before: a page that read the copy there may have written its own in its place.
			key = storage.getItem(plain) === null
				? plain
				: `${plain}:${crypto.randomUUID()}`,
			...rest
		] = this.#own(name);
		try {
			storage.setItem(key, text);
		} catch {
			return false;
		}
		if (!this.#active()) {
			if (storage.getItem(key) === text) storage.removeItem(key);
			return false;
		}
		// Only once their words are safe in the one above.
		for (const old of rest) storage.removeItem(old);
		this.#seen.set(name, new Map([[key, text]]));
		return true;
	}

	/** One text that all pages read and write over, under a name of its own. */
	shared<S>(name: string): S | undefined {
		if (!this.#active()) return undefined;
		try {
			return JSON.parse(this.storage?.getItem(this.#key(name)) ?? "");
		} catch {
			return undefined;
		}
	}
	share(name: string, value: unknown): void {
		if (!this.#active(true)) return;
		const key = this.#key(name);
		try {
			this.storage?.setItem(key, JSON.stringify(value));
		} catch {
			// No room: the other pages then keep words they could have let go.
		}
	}

	/** Drops what this page stands for: the server has it all. */
	drop(name: string): void {
		if (!this.#active()) return;
		for (const key of this.#own(name)) this.storage?.removeItem(key);
		this.#seen.delete(name);
	}
}
