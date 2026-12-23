import {
	isStartOver,
	type PocketAct,
	type RoomMessage,
} from "../../src/api-types.ts";
import type { PrimaryItem } from "./approval-timeline.ts";
import type { TaskMessage } from "./task-workspace.ts";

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
	place: string | null;
	surface: string | undefined;
	/** The turn of a task's conversation it was. */
	turnId: string | undefined;
	at: string;
	/** The id of the message it stands below; 0 before the first one. */
	after: number | string;
	/** The turn posted nothing, so its cards themselves say whose they are, and when. */
	alone: boolean;
	cards: NoteDeed[];
}

/** What is known of the conversation the cards are placed in: a room's, or a task's. */
interface Said<Message> {
	messages: readonly Message[];
	/** Older messages than the first one here exist. */
	more: boolean;
	/** A turn runs in it now. */
	typing: boolean;
}
export type TaskSaid = Pick<TaskMessage, "id" | "from" | "at" | "turnId">;
export type RoomTalk = Said<RoomMessage> & { task?: undefined };
export interface TaskTalk extends Omit<Said<TaskSaid>, "typing"> {
	task: true;
	/** The acts whose turn is over and has its answer among the messages, or none. */
	ended: ReadonlySet<string>;
}
export type Talk = RoomTalk | TaskTalk;

export type Stand = Pick<NoteSet, "after" | "alone">;

/** The most cards that stand one by one; the notes of a turn with more are one pile. */
export const APART = 3;

/** A quiet run after a pause this long is another one: no act says which run it was of. */
const PAUSE_MS = 5 * 60_000;

const time = (iso: string) => Date.parse(iso);

/** Where an act stands; nothing while that is to be waited for. */
export function standOf(act: PocketAct, talk: Talk): Stand | undefined {
	if (talk.task) return standInTask(act, talk);
	const { messages, more } = talk;
	const [first] = messages;
	const last = messages.at(-1);
	const { reply } = act;
	if (act.place === null) {
		// It was elsewhere, so no message here is its answer; it goes and comes with those of its time.
		const early = first && time(act.at) < time(first.at);
		return early && (more || isStartOver(first))
			? undefined
			: { after: 0, alone: true };
	}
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

/** Where an act stands in a task's conversation, whose messages say which turn they are of. */
function standInTask(act: PocketAct, talk: TaskTalk): Stand | undefined {
	const { turnId, at } = act;
	const { messages, more } = talk;
	const own = messages.filter((one) => turnId && one.turnId === turnId);
	const answer = own.findLast(({ from }) => from === "knight");
	if (answer) return { after: answer.id, alone: false };
	const [first] = messages;
	if (more && !own.length && (!first?.at || time(at) < time(first.at)))
		return undefined;
	return waitsForAnswer(act, talk) ? undefined : { after: 0, alone: true };
}

/** Whether an answer of the act's turn may still come: only of the last turn, for one follows the other. */
export function waitsForAnswer(
	{ id, turnId, reply, at }: PocketAct,
	{ messages, ended }: Pick<TaskTalk, "messages" | "ended">,
): boolean {
	if (reply !== undefined || ended.has(id)) return false;
	return !messages.some((one) =>
		one.turnId === turnId
			? one.from === "knight"
			: one.at && time(one.at) > time(at),
	);
}

/**
 * The message an act's turn ended with, for an act that does not say: the knight's next one. After a
 * run that posted nothing, that is the answer of a later run when nothing in the conversation began
 * it, such as a schedule's; the two cannot be told apart from here.
 */
function answerOf(
	act: PocketAct,
	{ messages, typing }: Said<RoomMessage>,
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
		const { agent, caller, cause, place, surface, turnId, at, note } = act;
		const same = turns.findLast(
			(one) =>
				one.after === stand.after &&
				one.alone === stand.alone &&
				one.agent === agent &&
				one.place === place &&
				one.surface === surface &&
				one.turnId === turnId &&
				(!stand.alone ||
					turnId !== undefined ||
					(one.caller === caller && time(at) - ended(one) < PAUSE_MS)),
		);
		const turn: NoteSet = same ?? {
			...{ key: act.id, agent, caller, cause, place, surface, turnId, at },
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

/** The rows of a conversation with what knights did: below the message of the turn, or at its own time where there is none. */
export function amongRows<Row>(
	rows: Row[],
	turns: readonly NoteSet[],
	{
		at,
		id,
		put,
	}: {
		/** When a row was; `NaN` where it says nothing of that. */
		at(row: Row): number;
		/** The id of the message a row is. */
		id(row: Row): NoteSet["after"] | undefined;
		put(turn: NoteSet): Row;
	},
): Row[] {
	if (!turns.length) return rows;
	const below = Map.groupBy(
		turns.filter(({ alone }) => !alone),
		({ after }) => after,
	);
	const alone = turns.filter((turn) => turn.alone);
	const all: Row[] = [];
	const before = (end: number) => {
		for (let [next] = alone; next && time(next.at) < end; [next] = alone) {
			all.push(put(next));
			alone.shift();
		}
	};
	for (const row of rows) {
		before(at(row));
		all.push(row);
		const name = id(row);
		if (name !== undefined) all.push(...(below.get(name) ?? []).map(put));
	}
	before(Number.POSITIVE_INFINITY);
	return all;
}

/** The conversation of a room with what knights did. */
export const withNotes = (
	items: PrimaryItem[],
	turns: readonly NoteSet[],
): PrimaryItem[] =>
	amongRows(items, turns, {
		at: timeOf,
		id: (item) => (item.kind === "message" ? item.message.id : undefined),
		put: (turn) => ({ kind: "notes", turn }),
	});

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
