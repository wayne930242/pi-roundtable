import type {
	PocketAct,
	PocketActChange,
	PocketActsPage,
	PocketSettleInput,
	ServerFrame,
} from "../../src/api-types.ts";
import { turnedAway } from "./api.ts";
import { store } from "./app-store.ts";
import { frameListeners } from "./frame-taps.ts";
import { translate as t } from "./messages.ts";
import type { PocketBook } from "./pocket-book.ts";
import { changeOf, type Earlier, heard, settle } from "./pocket-undo.ts";

// What knights did with the notes, as one place of a page shows it: it reads the acts anew when the
// server says so, keeps how each card stands, and hands on the person's word on them.

const GATHER_MS = 120;
const AGAIN_MS = 3000;
const SLOWEST_MS = 60_000;

/** How a card stands on this page; only the person's word on its acts is kept anywhere else. */
export interface CardView {
	/** What the person pressed; without it the card stands as its acts say. */
	open?: boolean;
	/** It shows what changed, not the note as it is. */
	diff?: boolean;
	/** A pile shows its notes. */
	list?: boolean;
	/** What stood where the person wrote since, so that it could not be put back. */
	earlier?: Earlier | undefined;
	/** The notes of a pile that stayed as they are, for the same reason. */
	stuck?: ReadonlySet<string>;
	/** Its answer is on the way. */
	busy?: boolean;
	/** What a screen reader is told about the last press. */
	said?: string;
}

/** What was read, and what else to keep once it counts. */
export interface Loaded {
	acts: PocketAct[];
	keep(): void;
}

export abstract class ActDesk {
	revision = 0;
	readonly book: PocketBook;
	protected acts: ReadonlyMap<string, PocketAct> = new Map();
	protected readonly views = new Map<string, CardView>();
	protected readonly changes = new Map<
		string,
		PocketActChange | "asked" | "none"
	>();
	/** Counts what the person pressed. */
	protected moves = 0;
	/** Where in which card the keyboard goes once it is drawn. */
	focus: { card: string; to: string } | undefined;
	protected isOpen = false;
	readonly #listeners = new Set<() => void>();
	#due = false;
	#running = false;
	/** Counts the person's words on acts, for a page read meanwhile is older than they are. */
	#settles = 0;
	#delay = AGAIN_MS;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(book: PocketBook) {
		this.book = book;
	}

	/** Reads the acts, for as long as `isOpen`. */
	protected abstract load(): Promise<Loaded>;
	/** Whether it is known by now what to read. */
	protected canRead(): boolean {
		return true;
	}
	/** The notebook changed. */
	protected noticed(): void {}
	/** Whether what was done with these notes is shown here. */
	protected concerns(_notes: readonly string[]): boolean {
		return true;
	}
	/** Why something was not undone, or not put back. */
	get rewritten(): string {
		return t("You have rewritten this paragraph since, so it was left alone.");
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	};
	protected changed(): void {
		this.revision += 1;
		for (const listener of [...this.#listeners]) listener();
	}

	/** Follows the notebook and the server until the function it returns is called. */
	readonly open = (): (() => void) => {
		this.isOpen = true;
		const off = this.book.subscribe(() => this.noticed());
		const onFrame = (frame: ServerFrame) => {
			if (frame.type === "pocket" && frame.acts && this.concerns(frame.ids))
				this.#soon(GATHER_MS);
		};
		frameListeners.add(onFrame);
		let { connects } = store.getState();
		// What was done while the socket was away was not told.
		const away = store.subscribe(() => {
			const now = store.getState().connects;
			if (now === connects) return;
			connects = now;
			this.read();
		});
		if (this.#due) this.read();
		return () => {
			this.isOpen = false;
			off();
			away();
			frameListeners.delete(onFrame);
			clearTimeout(this.#timer);
			this.#timer = undefined;
		};
	};

	#soon(ms: number) {
		this.#timer ??= setTimeout(() => {
			this.#timer = undefined;
			this.read();
		}, ms);
	}
	protected read(): void {
		this.#due = true;
		if (this.#running || !this.isOpen || !this.canRead()) return;
		this.#running = true;
		this.#reading().finally(() => {
			this.#running = false;
		});
	}
	async #reading() {
		while (this.#due && this.isOpen) {
			this.#due = false;
			const settles = this.#settles;
			let loaded: Loaded;
			try {
				loaded = await this.load();
			} catch (error) {
				this.failed(error);
				return;
			}
			if (!this.isOpen) return;
			if (settles !== this.#settles) {
				this.#due = true;
				continue;
			}
			this.#delay = AGAIN_MS;
			loaded.keep();
			this.acts = new Map(loaded.acts.map((act) => [act.id, act]));
			heard(this.book, loaded.acts);
			this.changed();
		}
	}
	protected page(query: Record<string, string>): Promise<PocketActsPage> {
		return this.book.server.ask(`pocket/acts?${new URLSearchParams(query)}`);
	}
	/** Asks again later, unless the server said that this login may not ask. */
	protected failed(error: unknown): void {
		if (!this.isOpen || turnedAway(error)) return;
		this.#soon(this.#delay);
		this.#delay = Math.min(this.#delay * 2, SLOWEST_MS);
	}

	/** What the acts changed; a card draws with `changesOf` once they are here. */
	async texts(ids: readonly string[]): Promise<void> {
		const ask = async (id: string) => {
			if (typeof this.changes.get(id) !== "object")
				this.changes.set(id, "asked");
			try {
				this.changes.set(id, await changeOf(this.book, id));
			} catch (error) {
				// The card is drawn without it, and a press asks again.
				this.changes.set(id, "none");
				throw error;
			}
		};
		try {
			await Promise.all(ids.map(ask));
		} finally {
			this.changed();
		}
	}
	changesOf(acts: readonly PocketAct[]): PocketActChange[] {
		return acts.flatMap(({ id }) => {
			const change = this.changes.get(id);
			return typeof change === "object" ? [change] : [];
		});
	}

	view(card: string): CardView {
		return this.views.get(card) ?? {};
	}
	/** `to` names what the keyboard is on afterwards. */
	set(card: string, view: CardView, to?: string): void {
		this.views.set(card, { ...this.view(card), ...view });
		if (to) this.focus = { card, to };
		this.moves += 1;
		this.changed();
	}

	/** Keeps the person's word on some acts: at once here, and taken back when it cannot be kept. */
	async settle(ids: string[], as: PocketSettleInput["as"]): Promise<void> {
		if (!ids.length) return;
		const before = ids.flatMap((id) => this.acts.get(id) ?? []);
		this.#put(before.map((act) => ({ ...act, settled: as })));
		try {
			this.#put(await settle(this.book, ids, as));
		} catch (error) {
			this.#put(before);
			throw error;
		}
	}
	#put(acts: readonly PocketAct[]) {
		this.#settles += 1;
		const all = new Map(this.acts);
		for (const act of acts) if (all.has(act.id)) all.set(act.id, act);
		this.acts = all;
		this.changed();
	}
}
