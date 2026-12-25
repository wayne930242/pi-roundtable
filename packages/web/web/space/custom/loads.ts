import type { Id } from "../../../src/space/types.ts";

/** Where a tab notes, by Space, which parts were about to load. */
export const LOADS = "rt-space-parts";
const BEAT_MS = 1_000;
/** So many beats on time, one after the other, are quiet. */
const QUIET = 5;

type Note = Record<string, Id[]>;
type Tab = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Which parts are loading. Some work of a part can freeze the page before anything ends the part,
 * and then only this note tells of it: it is made before a part loads, and taken back once the page
 * went on for some seconds. A page that finds it opens that Space without its parts.
 */
export class Loads {
	readonly #before: Note;
	/** Those of this page, with their beats on time; none before the part has opened. */
	readonly #now = new Map<string, number | undefined>();
	/** Shown again since, and quiet. */
	readonly #calm = new Set<string>();
	#note: Note;
	#last: number;
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(
		private readonly tab: Tab | undefined,
		private readonly clock = () => performance.now(),
	) {
		this.#before = this.#read();
		this.#note = this.#before;
		this.#last = clock();
		globalThis.window?.addEventListener("pagehide", this.left);
	}
	close(): void {
		clearInterval(this.#timer);
		globalThis.window?.removeEventListener("pagehide", this.left);
	}
	#read(): Note {
		try {
			const note: unknown = JSON.parse(this.tab?.getItem(LOADS) ?? "{}");
			return Object.fromEntries(
				Object.entries(note ?? {}).filter(([, els]) => Array.isArray(els)),
			);
		} catch {
			return {};
		}
	}

	/** The page stood still when this Space was open last, and this part was not quiet since. */
	stood(space: string, el: Id): boolean {
		return !!this.#before[space]?.length && !this.#calm.has(keyOf(space, el));
	}
	begin(space: string, el: Id): void {
		if (!this.#now.size) this.#last = this.clock();
		this.#now.set(keyOf(space, el), undefined);
		this.#write(space, el, true);
		this.#timer ??= setInterval(this.beat, BEAT_MS);
	}
	opened(space: string, el: Id): void {
		if (this.#now.has(keyOf(space, el))) this.#now.set(keyOf(space, el), 0);
	}
	/** It is over, and the page goes on. */
	calm(space: string, el: Id): void {
		if (!this.#now.delete(keyOf(space, el))) return;
		this.#calm.add(keyOf(space, el));
		this.#write(space, el, false);
	}
	/** It went with its page before it was quiet: that tells nothing of one that stood still before. */
	gone(space: string, el: Id): void {
		if (!this.#now.delete(keyOf(space, el))) return;
		if (!this.#before[space]?.includes(el)) this.#write(space, el, false);
	}
	readonly beat = (): void => {
		const late = this.#late();
		this.#last = this.clock();
		for (const [key, beats] of this.#now) {
			if (beats === undefined) continue;
			const next = late ? 0 : beats + 1;
			if (next < QUIET) this.#now.set(key, next);
			else this.calm(...partsOf(key));
		}
		if (this.#now.size) return;
		clearInterval(this.#timer);
		this.#timer = undefined;
	};
	/** He goes on to another page. One that stood still until just now keeps its note. */
	readonly left = (): void => {
		if (this.#late()) return;
		for (const key of [...this.#now.keys()]) this.gone(...partsOf(key));
	};
	#late(): boolean {
		return this.clock() - this.#last > 2 * BEAT_MS;
	}

	#write(space: string, el: Id, on: boolean): void {
		const others = (this.#note[space] ?? []).filter((one) => one !== el);
		const { [space]: _, ...rest } = this.#note;
		const els = on ? [...others, el] : others;
		this.#note = els.length ? { ...rest, [space]: els } : rest;
		try {
			if (Object.keys(this.#note).length)
				this.tab?.setItem(LOADS, JSON.stringify(this.#note));
			else this.tab?.removeItem(LOADS);
		} catch {
			// No room for it.
		}
	}
}
const keyOf = (space: string, el: Id) => `${space} ${el}`;
const partsOf = (key: string) => key.split(" ", 2) as [string, Id];
