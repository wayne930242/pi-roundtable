import {
	isStartOver,
	type PocketAct,
	type RoomMessage,
} from "../../src/api-types.ts";
import type { PrimaryItem } from "./approval-timeline.ts";

// What knights did with the notes, as a conversation shows it: a set of cards for each turn, below
// the message the turn ended with. Nothing of it is in the messages; it is placed among them here.

/** One note a turn did something with. */
export interface NoteDeed {
	note: string;
	/** What was done with it, the oldest first. */
	acts: PocketAct[];
	/** No later card of the conversation is this note's. */
	newest: boolean;
}

/** What one turn did. */
export interface NoteSet {
	/** Its first act's id, by which its cards keep their state wherever they stand. */
	key: string;
	agent: string;
	caller: string | null;
	cause: PocketAct["cause"];
	at: string;
	/** The id of the message it stands below; 0 before the first one. */
	after: number;
	/** The turn posted nothing, so its cards themselves say whose they are, and when. */
	alone: boolean;
	cards: NoteDeed[];
}

/** What is known of the conversation the cards are placed in. */
export interface Talk {
	messages: readonly RoomMessage[];
	/** Older messages than the first one here exist. */
	more: boolean;
	/** A turn runs in it now. */
	typing: boolean;
}

export type Stand = Pick<NoteSet, "after" | "alone">;

/** The most cards that stand one by one; the notes of a turn with more are one pile. */
export const APART = 3;

/** A quiet run after a pause this long is another one: no act says which run it was of. */
const PAUSE_MS = 5 * 60_000;

const time = (iso: string) => Date.parse(iso);

/** Where an act stands; nothing while that is to be waited for. */
export function standOf(act: PocketAct, talk: Talk): Stand | undefined {
	const { messages, more } = talk;
	const [first] = messages;
	const last = messages.at(-1);
	const { reply } = act;
	if (reply && messages.some(({ id }) => id === reply))
		return { after: reply, alone: false };
	if (reply && (!last || reply > last.id)) return undefined;
	const answer = reply === undefined ? answerOf(act, talk) : undefined;
	if (answer === "waits") return undefined;
	if (answer) return { after: answer, alone: false };
	const before = messages.findLast(({ at }) => time(at) <= time(act.at));
	// Older messages come first, and what a new start put away stays away.
	if (!before && first && (more || isStartOver(first))) return undefined;
	return { after: before?.id ?? 0, alone: true };
}

/**
 * The message an act's turn ended with, for an act that does not say: the knight's next one. After a
 * run that posted nothing, that is the answer of a later run when nothing in the conversation began
 * it, such as a schedule's; the two cannot be told apart from here.
 */
function answerOf(
	act: PocketAct,
	{ messages, typing }: Talk,
): number | "waits" | undefined {
	for (const message of messages) {
		if (time(message.at) < time(act.at) || message.intercom) continue;
		if (message.kind === "agent" && message.agent === act.agent)
			return message.id;
		if (begins(message)) return undefined;
	}
	return typing ? "waits" : undefined;
}

/** Whether a message starts a turn of its own: not one that joined a running turn, or waits behind it. */
const begins = ({ kind, delivery, note }: RoomMessage) =>
	kind === "integration" || (kind === "owner" && !delivery && !note);

/**
 * The cards of a conversation, turn by turn in order. `held` keeps acts where they stand while
 * something is written in their card: a field that moves loses its caret.
 */
export function noteSets(
	acts: readonly PocketAct[],
	talk: Talk,
	held?: ReadonlyMap<string, Stand>,
): NoteSet[] {
	const turns: NoteSet[] = [];
	const ordered = [...acts].sort(
		(a, b) => time(a.at) - time(b.at) || (a.id < b.id ? -1 : 1),
	);
	for (const act of ordered) {
		const stand = held?.get(act.id) ?? standOf(act, talk);
		if (!stand) continue;
		const { agent, caller, cause, at, note } = act;
		const same = turns.findLast(
			(one) =>
				one.after === stand.after &&
				one.alone === stand.alone &&
				one.agent === agent &&
				(!stand.alone ||
					(one.caller === caller && time(at) - ended(one) < PAUSE_MS)),
		);
		const turn: NoteSet = same ?? {
			...{ key: act.id, agent, caller, cause, at },
			...stand,
			cards: [],
		};
		if (!same) turns.push(turn);
		const card = turn.cards.find((one) => one.note === note);
		if (card) card.acts.push(act);
		else turn.cards.push({ note, acts: [act], newest: true });
	}
	const shown = new Set<string>();
	for (const card of turns.flatMap(({ cards }) => cards).reverse()) {
		card.newest = !shown.has(card.note);
		shown.add(card.note);
	}
	return turns;
}
const ended = ({ cards }: NoteSet) =>
	Math.max(...cards.flatMap(({ acts }) => acts.map(({ at }) => time(at))));

const timeOf = (item: PrimaryItem): number => {
	switch (item.kind) {
		case "message":
			return time(item.message.at);
		case "task":
			return time(item.task.placedAt);
		case "card":
			return time(item.card.frame.at ?? "");
		case "approval":
			return Number.NaN;
		default:
			return Number.POSITIVE_INFINITY;
	}
};

/** The conversation with what knights did: below the message of the turn, or at its own time where there is none. */
export function withNotes(
	items: PrimaryItem[],
	turns: readonly NoteSet[] | undefined,
): PrimaryItem[] {
	if (!turns?.length) return items;
	const below = Map.groupBy(
		turns.filter(({ alone }) => !alone),
		({ after }) => after,
	);
	const alone = turns.filter((turn) => turn.alone);
	const all: PrimaryItem[] = [];
	const before = (at: number) => {
		for (let [next] = alone; next && time(next.at) < at; [next] = alone) {
			all.push({ kind: "notes", turn: next });
			alone.shift();
		}
	};
	for (const item of items) {
		before(timeOf(item));
		all.push(item);
		if (item.kind === "message")
			for (const turn of below.get(item.message.id) ?? [])
				all.push({ kind: "notes", turn });
	}
	before(Number.POSITIVE_INFINITY);
	return all;
}

// ── What a card says was done ──

export type Did =
	| "create"
	| "edit"
	| "pin"
	| "unpin"
	| "color"
	| "archive"
	| "restore"
	| "show";

/** The one word for what was done with a note; `pinned` is how the knight left it. */
export function didOf(acts: readonly PocketAct[], pinned: boolean): Did {
	const has = (kind: PocketAct["kind"]) =>
		acts.some((act) => act.kind === kind);
	const changed = new Set(acts.flatMap(({ fields }) => fields));
	if (has("create")) return "create";
	if (changed.has("title") || changed.has("body")) return "edit";
	const filed = acts.findLast(
		({ kind }) => kind === "archive" || kind === "restore",
	);
	if (filed) return filed.kind === "archive" ? "archive" : "restore";
	if (changed.has("pinned")) return pinned ? "pin" : "unpin";
	return changed.has("color") ? "color" : "show";
}

/** The kinds that say something of the words, so their card shows the paper. */
export const hasPaper = (did: Did): boolean =>
	did === "create" || did === "edit" || did === "show";

/** What there is to take back. */
export const undoable = (acts: readonly PocketAct[]): PocketAct[] =>
	acts.filter(({ kind, settled }) => kind !== "show" && settled !== "undone");
/** What can be put there again. */
export const undoneOf = (acts: readonly PocketAct[]): PocketAct[] =>
	acts.filter(({ settled }) => settled === "undone");
/** All that was done with the note is taken back. */
export const isUndone = (acts: readonly PocketAct[]): boolean =>
	undoneOf(acts).length > 0 && undoable(acts).length === 0;
/** The person has said something to all of it. */
export const isSettled = (acts: readonly PocketAct[]): boolean =>
	acts.every(({ settled }) => settled !== null);
