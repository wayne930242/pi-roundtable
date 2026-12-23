import type { PocketAct, PocketActsPage } from "../../src/api-types.ts";
import { ActDesk, type Loaded } from "./note-acts.ts";
import { type TaskRead, TurnEnds } from "./note-ends.ts";
import { MOST, paperRows } from "./note-rows.ts";
import {
	APART,
	didOf,
	hasPaper,
	isSettled,
	type NoteDeed,
	type NoteSet,
	noteSets,
	type RoomTalk,
	type Stand,
} from "./pocket-acts.ts";
import type { PocketBook } from "./pocket-book.ts";
import type { Paper } from "./pocket-paper.ts";
import type { Caret } from "./pocket-text.ts";

// What knights did with the notes, for one conversation: it reads the acts and the notes they are
// of, says which cards can be drawn, and keeps how each stands on this page. A login has a notebook
// of its own, so another one starts with nothing.

const PAGE = 100;

/** Where the caret goes in a card that is opened to be written in. */
export type Spot = { title: number } | Caret;

/** What the page knows of the conversation. */
export type Said = RoomTalk | TaskRead;
const readOf = (talk: Said) => (talk.task ? talk.read : undefined);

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

export class NoteDesk extends ActDesk {
	readonly #places: readonly string[];
	/** How far back they were read. */
	#covered = Number.POSITIVE_INFINITY;
	#floor = Number.POSITIVE_INFINITY;
	/** When the newest act of the first reading was: only a later one arrives before the person's eyes. */
	#began: number | undefined;
	readonly #notes = new Map<string, "asked" | "none">();
	/** The papers the cards were drawn with. */
	#papers = new Map<string, Paper | undefined>();
	#wanted: { notes: string[]; changes: string[] } = { notes: [], changes: [] };
	#shown: { talk: Said; day: string; revision: number; now: Shown } | undefined;
	editing: Editing | undefined;
	readonly #ends = new TurnEnds();
	/** How many sheets are on the page. */
	#sheets = 0;
	/** The turns that were drawn: they never wait again. */
	readonly #drawn = new Set<string>();
	/** `places` are the conversation, and what else its acts are kept under. */
	constructor(book: PocketBook, places: readonly string[]) {
		super(book);
		this.#places = places;
	}

	protected override noticed(): void {
		const { editing } = this;
		const other = [...this.#papers].some(
			([id, paper]) => id !== editing?.note && this.book.paper(id) !== paper,
		);
		if (other) this.changed();
	}

	/** The conversation is loaded back to this time, so the acts are read as far. */
	reach(floor: number): void {
		if (floor >= this.#floor) return;
		this.#floor = floor;
		if (floor < this.#covered) this.read();
	}

	protected override canRead(): boolean {
		return this.#floor !== Number.POSITIVE_INFINITY;
	}
	protected async load(): Promise<Loaded> {
		const read = await Promise.all(
			this.#places.map((place) => this.#actsOf(place)),
		);
		return {
			acts: read.flatMap(({ acts }) => acts),
			keep: () => {
				this.#covered = Math.max(...read.map(({ covered }) => covered));
				this.#began ??= Math.max(
					...read.map(({ acts }) => Date.parse(acts[0]?.at ?? "") || 0),
				);
			},
		};
	}
	async #actsOf(place: string) {
		const acts: PocketAct[] = [];
		let next: string | null = null;
		let last = Number.POSITIVE_INFINITY;
		do {
			const page: PocketActsPage = await this.page({
				place,
				limit: String(PAGE),
				...(next && { cursor: next }),
			});
			acts.push(...page.acts);
			next = page.next;
			last = Date.parse(acts.at(-1)?.at ?? "");
		} while (next && last >= this.#floor && this.isOpen);
		return { acts, covered: next ? last : Number.NEGATIVE_INFINITY };
	}

	/** The cards that stand in the conversation now. A turn waits until all of it can be drawn. */
	show(talk: Said, day: string, dayOf: DayOf): Shown {
		const { revision } = this;
		const old = this.#shown;
		if (
			old?.revision === revision &&
			old.day === day &&
			old.talk.messages === talk.messages &&
			old.talk.more === talk.more &&
			old.talk.typing === talk.typing &&
			readOf(old.talk) === readOf(talk)
		)
			return old.now;
		this.#wanted = { notes: [], changes: [] };
		this.#papers = new Map();
		const { editing } = this;
		const { ended } = this.#ends;
		if (talk.task) this.#ends.look(this.acts.values(), talk);
		const said = talk.task ? { ...talk, ended } : talk;
		const written = ({ cards }: NoteSet) =>
			cards.some((deed) => cardOf(deed) === editing?.card);
		const turns = noteSets([...this.acts.values()], said, editing?.held)
			.map((turn) =>
				editing && written(turn) ? { ...turn, key: editing.turn } : turn,
			)
			.filter((turn) => this.#ready(turn, day, dayOf))
			.map((turn) => ({
				...turn,
				cards: turn.cards.filter(({ note }) => this.#papers.get(note)),
			}))
			.filter(({ cards }) => cards.length > 0);
		for (const { key } of turns) this.#drawn.add(key);
		const now = { turns, day, moves: this.moves };
		this.#shown = { talk, day, revision, now };
		return now;
	}
	#ready(turn: NoteSet, day: string, dayOf: DayOf): boolean {
		let ready = true;
		const cards = turn.cards.filter(({ note }) => this.book.paper(note));
		const piled = this.isPile({ ...turn, cards });
		for (const deed of turn.cards) {
			const { note, acts } = deed;
			const paper = this.book.paper(note);
			this.#papers.set(note, paper);
			if (!paper) {
				if (this.#notes.get(note) === "none") continue;
				this.#wanted.notes.push(note);
				ready = false;
				continue;
			}
			const open = this.stands(turn, deed, { piled, day, dayOf });
			for (const { id } of this.#telling(acts, paper, open))
				if (!this.changes.has(id) || this.changes.get(id) === "asked") {
					this.#wanted.changes.push(id);
					ready = false;
				}
		}
		return ready || this.#drawn.has(turn.key);
	}
	/**
	 * The acts whose texts a card needs before it is drawn: how a pin was left, and, where it stands
	 * open, which lines of a long note changed and whether the words are another's by now.
	 */
	#telling(
		acts: readonly PocketAct[],
		paper: Paper,
		open: boolean,
	): PocketAct[] {
		const edits = acts.filter(({ kind }) => kind === "edit");
		const did = didOf(acts, paper.pinned);
		if (did === "pin" || did === "unpin") return edits;
		const moved = paper.version > Math.max(...acts.map((act) => act.toVersion));
		return open &&
			did === "edit" &&
			!isSettled(acts) &&
			(moved || paperRows(paper.body).length > MOST)
			? edits
			: [];
	}

	/** The acts whose texts a folded card needs before it is unfolded. */
	untold({ note, acts }: NoteDeed): string[] {
		const paper = this.book.paper(note);
		return paper ? this.#telling(acts, paper, true).map(({ id }) => id) : [];
	}

	/** Asks for what the cards wait for, the messages by `reread`; called after they were drawn. */
	fetch(reread: () => void): void {
		if (this.#ends.due()) reread();
		const notes = this.#wanted.notes.filter((id) => !this.#notes.has(id));
		if (notes.length) {
			for (const id of notes) this.#notes.set(id, "asked");
			this.book.refresh([...new Set(notes)]).then(
				() => {
					for (const id of notes)
						if (this.book.paper(id)) this.#notes.delete(id);
						else this.#notes.set(id, "none");
					this.changed();
				},
				(error) => {
					for (const id of notes) this.#notes.delete(id);
					this.failed(error);
				},
			);
		}
		for (const id of this.#wanted.changes)
			if (!this.changes.has(id)) void this.texts([id]).catch(() => undefined);
	}
	/** Whether undoing its pile left this note as it is. */
	leftAlone(note: string): boolean {
		return [...this.views.values()].some(({ stuck }) => stuck?.has(note));
	}
	/** Whether the notes of a turn are one thing to look at, and not cards of their own. */
	isPile({ cards }: NoteSet): boolean {
		const { editing } = this;
		return cards.some((deed) => cardOf(deed) === editing?.card)
			? editing?.piled === true
			: cards.length > APART;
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
		this.changed();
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
}

/** The day of a time where the host is. */
export type DayOf = (iso: string) => string;
