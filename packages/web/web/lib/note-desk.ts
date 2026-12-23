import type {
	PocketAct,
	PocketActChange,
	PocketActsPage,
	PocketSettleInput,
	RoomMessage,
	ServerFrame,
} from "../../src/api-types.ts";
import { turnedAway } from "./api.ts";
import { store } from "./app-store.ts";
import { frameListeners } from "./frame-taps.ts";
import { MOST, paperRows } from "./note-rows.ts";
import {
	didOf,
	hasPaper,
	isSettled,
	type NoteDeed,
	type NoteSet,
	noteSets,
	type Stand,
	type Talk,
} from "./pocket-acts.ts";
import type { PocketBook } from "./pocket-book.ts";
import type { Paper } from "./pocket-paper.ts";
import type { Caret } from "./pocket-text.ts";
import { changeOf, type Earlier, heard, settle } from "./pocket-undo.ts";

// What knights did with the notes, for one conversation: it reads the acts and the notes they are
// of, says which cards can be drawn, and keeps how each stands on this page. A login has a notebook
// of its own, so another one starts with nothing.

const PAGE = 100;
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

/** Where the caret goes in a card that is opened to be written in. */
export type Spot = { title: number } | Caret;

export interface Editing {
	card: string;
	note: string;
	/** The key of its turn, kept when an earlier act of the turn becomes known: another would draw the field anew. */
	turn: string;
	spot: Spot | undefined;
	/** Its turn was a pile, and stays one or none while the field is open. */
	piled: boolean;
	held: ReadonlyMap<string, Stand>;
}

/** The cards of a conversation, the same object until something about them changes. */
export interface Shown {
	turns: readonly NoteSet[];
	/** Counts what the person pressed: only that makes the conversation glide. */
	moves: number;
	/** The day they are drawn on: a card of an earlier one starts folded. */
	day: string;
}

export const cardOf = ({ acts }: NoteDeed): string => acts[0]?.id ?? "";
export const pileOf = ({ key }: NoteSet): string => `${key}:pile`;

export class NoteDesk {
	revision = 0;
	readonly book: PocketBook;
	readonly #place: string;
	readonly #listeners = new Set<() => void>();
	#acts = new Map<string, PocketAct>();
	/** How far back they were read. */
	#covered = Number.POSITIVE_INFINITY;
	#floor = Number.POSITIVE_INFINITY;
	/** When the newest act of the first reading was: only a later one arrives before the person's eyes. */
	#began: number | undefined;
	readonly #views = new Map<string, CardView>();
	readonly #changes = new Map<string, PocketActChange | "asked" | "none">();
	readonly #notes = new Map<string, "asked" | "none">();
	/** The papers the cards were drawn with. */
	#papers = new Map<string, Paper | undefined>();
	#wanted: { notes: string[]; changes: string[] } = { notes: [], changes: [] };
	#shown: { talk: Talk; day: string; revision: number; now: Shown } | undefined;
	editing: Editing | undefined;
	/** How many sheets are on the page. */
	#sheets = 0;
	/** The turns that were drawn: they never wait again. */
	readonly #drawn = new Set<string>();
	#moves = 0;
	/** Where in which card the keyboard goes once it is drawn. */
	focus: { card: string; to: string } | undefined;
	#due = false;
	#running = false;
	/** Counts the person's words on acts, for a page read meanwhile is older than they are. */
	#settles = 0;
	#delay = AGAIN_MS;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#open = false;

	constructor(book: PocketBook, place: string) {
		this.book = book;
		this.#place = place;
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	};
	#changed() {
		this.revision += 1;
		for (const listener of [...this.#listeners]) listener();
	}

	/** Follows the notebook and the server until the function it returns is called. */
	readonly open = (): (() => void) => {
		this.#open = true;
		const off = this.book.subscribe(() => {
			const { editing } = this;
			for (const [id, paper] of this.#papers)
				if (id !== editing?.note && this.book.paper(id) !== paper)
					return this.#changed();
		});
		const onFrame = (frame: ServerFrame) => {
			if (frame.type === "pocket" && frame.acts) this.#soon(GATHER_MS);
		};
		frameListeners.add(onFrame);
		let { connects } = store.getState();
		// What was done while the socket was away was not told.
		const away = store.subscribe(() => {
			const now = store.getState().connects;
			if (now === connects) return;
			connects = now;
			this.#read();
		});
		if (this.#due) this.#read();
		return () => {
			this.#open = false;
			off();
			away();
			frameListeners.delete(onFrame);
			clearTimeout(this.#timer);
			this.#timer = undefined;
		};
	};

	/** The conversation is loaded back to this time, so the acts are read as far. */
	reach(floor: number): void {
		if (floor >= this.#floor) return;
		this.#floor = floor;
		if (floor < this.#covered) this.#read();
	}

	#soon(ms: number) {
		this.#timer ??= setTimeout(() => {
			this.#timer = undefined;
			this.#read();
		}, ms);
	}
	#read() {
		this.#due = true;
		if (this.#running || !this.#open || this.#floor === Infinity) return;
		this.#running = true;
		this.#pages().finally(() => {
			this.#running = false;
		});
	}
	async #pages() {
		while (this.#due && this.#open) {
			this.#due = false;
			const settles = this.#settles;
			const acts: PocketAct[] = [];
			let next: string | null = null;
			let last = Number.POSITIVE_INFINITY;
			try {
				do {
					const query = new URLSearchParams({
						place: this.#place,
						limit: String(PAGE),
						...(next && { cursor: next }),
					});
					const page: PocketActsPage = await this.book.server.ask(
						`pocket/acts?${query}`,
					);
					acts.push(...page.acts);
					next = page.next;
					last = Date.parse(acts.at(-1)?.at ?? "");
				} while (next && last >= this.#floor && this.#open);
			} catch (error) {
				this.#failed(error);
				return;
			}
			if (!this.#open) return;
			if (settles !== this.#settles) {
				this.#due = true;
				continue;
			}
			this.#delay = AGAIN_MS;
			this.#covered = next ? last : Number.NEGATIVE_INFINITY;
			this.#began ??= Date.parse(acts[0]?.at ?? "") || 0;
			this.#acts = new Map(acts.map((act) => [act.id, act]));
			heard(this.book, acts);
			this.#changed();
		}
	}
	/** Asks again later, unless the server said that this login may not ask. */
	#failed(error: unknown) {
		if (!this.#open || turnedAway(error)) return;
		this.#soon(this.#delay);
		this.#delay = Math.min(this.#delay * 2, SLOWEST_MS);
	}

	/** The cards that stand in the conversation now. A turn waits until all of it can be drawn. */
	show(talk: Talk, day: string): Shown {
		const { revision } = this;
		const old = this.#shown;
		if (
			old?.revision === revision &&
			old.day === day &&
			old.talk.messages === talk.messages &&
			old.talk.more === talk.more &&
			old.talk.typing === talk.typing
		)
			return old.now;
		this.#wanted = { notes: [], changes: [] };
		this.#papers = new Map();
		const { editing } = this;
		const written = ({ cards }: NoteSet) =>
			cards.some((deed) => cardOf(deed) === editing?.card);
		const turns = noteSets([...this.#acts.values()], talk, editing?.held)
			.map((turn) =>
				editing && written(turn) ? { ...turn, key: editing.turn } : turn,
			)
			.filter((turn) => this.#ready(turn))
			.map((turn) => ({
				...turn,
				cards: turn.cards.filter(({ note }) => this.#papers.get(note)),
			}))
			.filter(({ cards }) => cards.length > 0);
		for (const { key } of turns) this.#drawn.add(key);
		const now = { turns, day, moves: this.#moves };
		this.#shown = { talk, day, revision, now };
		return now;
	}
	#ready({ key, cards }: NoteSet): boolean {
		let ready = true;
		for (const { note, acts } of cards) {
			const paper = this.book.paper(note);
			this.#papers.set(note, paper);
			if (!paper) {
				if (this.#notes.get(note) === "none") continue;
				this.#wanted.notes.push(note);
				ready = false;
				continue;
			}
			for (const { id } of this.#telling(acts, paper))
				if (!this.#changes.has(id) || this.#changes.get(id) === "asked") {
					this.#wanted.changes.push(id);
					ready = false;
				}
		}
		return ready || this.#drawn.has(key);
	}
	/** The acts whose texts a card needs before it is drawn: how a pin was left, and which lines of a long note changed. */
	#telling(acts: readonly PocketAct[], paper: Paper): PocketAct[] {
		const edits = acts.filter(({ kind }) => kind === "edit");
		const did = didOf(acts, paper.pinned);
		if (did === "pin" || did === "unpin") return edits;
		const moved = paper.version > Math.max(...acts.map((act) => act.toVersion));
		return did === "edit" &&
			!isSettled(acts) &&
			(moved || paperRows(paper.body).length > MOST)
			? edits
			: [];
	}

	/** Asks for what the cards wait for; called after they were drawn. */
	fetch(): void {
		const notes = this.#wanted.notes.filter((id) => !this.#notes.has(id));
		if (notes.length) {
			for (const id of notes) this.#notes.set(id, "asked");
			this.book.refresh([...new Set(notes)]).then(
				() => {
					for (const id of notes)
						if (this.book.paper(id)) this.#notes.delete(id);
						else this.#notes.set(id, "none");
					this.#changed();
				},
				(error) => {
					for (const id of notes) this.#notes.delete(id);
					this.#failed(error);
				},
			);
		}
		for (const id of this.#wanted.changes)
			if (!this.#changes.has(id)) void this.texts([id]).catch(() => undefined);
	}
	/** What the acts changed; a card draws with `changesOf` once they are here. */
	async texts(ids: readonly string[]): Promise<void> {
		const ask = async (id: string) => {
			if (typeof this.#changes.get(id) !== "object")
				this.#changes.set(id, "asked");
			try {
				this.#changes.set(id, await changeOf(this.book, id));
			} catch (error) {
				// The card is drawn without it, and a press asks again.
				this.#changes.set(id, "none");
				throw error;
			}
		};
		try {
			await Promise.all(ids.map(ask));
		} finally {
			this.#changed();
		}
	}
	changesOf(acts: readonly PocketAct[]): PocketActChange[] {
		return acts.flatMap(({ id }) => {
			const change = this.#changes.get(id);
			return typeof change === "object" ? [change] : [];
		});
	}

	view(card: string): CardView {
		return this.#views.get(card) ?? {};
	}
	/** `to` names what the keyboard is on afterwards. */
	set(card: string, view: CardView, to?: string): void {
		this.#views.set(card, { ...this.view(card), ...view });
		if (to) this.focus = { card, to };
		this.#moves += 1;
		this.#changed();
	}
	/** Whether undoing its pile left this note as it is. */
	leftAlone(note: string): boolean {
		return [...this.#views.values()].some(({ stuck }) => stuck?.has(note));
	}
	/** Whether a pile stands open, and is not one line. */
	lies(turn: NoteSet, day: string, dayOf: DayOf): boolean {
		return (
			this.view(pileOf(turn)).open ??
			(dayOf(turn.at) === day &&
				!turn.cards.every((one) => isSettled(one.acts)))
		);
	}
	/** Whether a card shows its paper, and is not one line. */
	stands(
		turn: NoteSet,
		deed: NoteDeed,
		{ piled, day, dayOf }: { piled: boolean; day: string; dayOf: DayOf },
	): boolean {
		const card = cardOf(deed);
		if (this.editing?.card === card) return true;
		const { open } = this.view(card);
		if (open !== undefined) return open;
		const { acts, newest } = deed;
		return (
			!piled &&
			newest &&
			!isSettled(acts) &&
			dayOf(turn.at) === day &&
			hasPaper(didOf(acts, false))
		);
	}
	/** Whether a turn is let in before the person's eyes, or was there when the conversation was opened. */
	arrived({ at }: NoteSet): boolean {
		return this.#began !== undefined && Date.parse(at) > this.#began;
	}

	/** The card whose note was opened over the conversation, which the keyboard comes back to. */
	left: string | undefined;
	returned(): void {
		const { left } = this;
		this.left = undefined;
		if (!left) return;
		this.focus = { card: left, to: ".note-pen" };
		this.#changed();
	}

	/** Opens a card to be written in; one at a time. */
	edit(
		turn: NoteSet,
		deed: NoteDeed,
		piled: boolean,
		spot: Spot | undefined,
	): void {
		this.done();
		const { after, alone } = turn;
		this.editing = {
			card: cardOf(deed),
			note: deed.note,
			turn: turn.key,
			spot,
			piled,
			held: new Map(
				turn.cards.flatMap(({ acts }) =>
					acts.map(({ id }) => [id, { after, alone }] as const),
				),
			),
		};
		this.set(cardOf(deed), { open: true, diff: false, earlier: undefined });
	}
	/** Folds the sheet back to the paper. What was typed is in the notebook already. */
	done(to?: string): void {
		const { editing } = this;
		if (!editing) return;
		this.editing = undefined;
		this.book.flush(editing.note);
		this.set(editing.card, {}, to);
	}

	/**
	 * A sheet is on the page until the function it returns is called. One that leaves with its message
	 * is closed for good: it would open again by itself, under a person who writes elsewhere by then.
	 */
	readonly sheet = (): (() => void) => {
		this.#sheets += 1;
		return () => {
			this.#sheets -= 1;
			// The same drawing may put it back.
			queueMicrotask(() => {
				if (!this.#sheets) this.done();
			});
		};
	};

	/** Keeps the person's word on some acts: at once here, and taken back when it cannot be kept. */
	async settle(ids: string[], as: PocketSettleInput["as"]): Promise<void> {
		if (!ids.length) return;
		const before = ids.flatMap((id) => this.#acts.get(id) ?? []);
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
		const all = new Map(this.#acts);
		for (const act of acts) if (all.has(act.id)) all.set(act.id, act);
		this.#acts = all;
		this.#changed();
	}
}

/** The day of a time where the host is. */
export type DayOf = (iso: string) => string;

export const talkOf = (
	room:
		| { messages: readonly RoomMessage[]; more: boolean; typing: boolean }
		| undefined,
): Talk => ({
	messages: room?.messages ?? NONE,
	more: room?.more ?? false,
	typing: room?.typing ?? false,
});
const NONE: readonly RoomMessage[] = [];
