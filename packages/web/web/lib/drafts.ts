// What was typed in a room and not sent yet. Switching rooms in place remounts the room's page, so
// the text waits here, per room, until the person comes back or sends it.

import {
	REPLY_CARD_CHARS,
	type RoomMessage,
	type RoomReply,
} from "../../src/api-types.ts";
import { signal } from "./signal.ts";

const drafts = new Map<string, string>();

/** The unsent text of a room; empty when there is none. */
export const draftOf = (room: string): string => drafts.get(room) ?? "";

/** Keeps a room's unsent text; empty text forgets it. */
export function keepDraft(room: string, text: string): void {
	if (text === "") drafts.delete(room);
	else drafts.set(room, text);
}

/** The message a room's unsent words reply to, as the card over the box shows it. */
export type DraftReply = Exclude<RoomReply, { gone: true }>;

const replies = new Map<string, DraftReply>();
const cards = signal();

/** What a room's next message replies to; undefined for none. */
export const replyOf = (room: string): DraftReply | undefined =>
	replies.get(room);

export const useReply = (room: string): DraftReply | undefined =>
	cards.use(() => replies.get(room));

/** Sets what a room's next message replies to: one message at a time, or none. */
export function keepReply(room: string, reply: DraftReply | undefined): void {
	if (reply) replies.set(room, reply);
	else if (!replies.delete(room)) return;
	cards.emit();
}

/** Forgets what was not sent in a room: its text and what it replies to. */
export function dropDraft(room: string): void {
	keepDraft(room, "");
	keepReply(room, undefined);
}

const askers = new Map<string, Set<() => void>>();

/** Hears that a message of the room is to be replied to, once its card is set; returns the way to stop. */
export function onReplyAsked(room: string, listener: () => void): () => void {
	const set = askers.get(room) ?? new Set();
	set.add(listener);
	askers.set(room, set);
	return () => {
		set.delete(listener);
		if (set.size === 0) askers.delete(room);
	};
}

/** Puts a message's card over its room's box, in place of the one there; what is typed stays, and an open box takes the focus. */
export function replyTo(message: RoomMessage): void {
	const { id, room, author, text, files } = message;
	const [file] = files;
	keepReply(room, {
		id,
		author,
		text: text.slice(0, REPLY_CARD_CHARS),
		...(file ? { file: file.name } : {}),
	});
	for (const listener of askers.get(room) ?? []) listener();
}

const mentioners = new Map<string, Set<(name: string) => void>>();

/** Hears of a name to mention in a room's box, which puts it where the caret is; returns the way to stop. */
export function onMentionRequested(
	room: string,
	listener: (name: string) => void,
): () => void {
	const set = mentioners.get(room) ?? new Set();
	set.add(listener);
	mentioners.set(room, set);
	return () => {
		set.delete(listener);
		if (set.size === 0) mentioners.delete(room);
	};
}

/** `text` with `@name ` put in at `from`..`to` (a space before it when a word stands there); the caret's place after it comes with it. */
export function withMention(
	text: string,
	name: string,
	from = text.length,
	to = from,
): { text: string; caret: number } {
	const before = text.slice(0, from);
	const after = text.slice(to);
	const lead = before === "" || /\s$/.test(before) ? "" : " ";
	// A space already after the caret closes the mention, and the caret steps over it.
	const gap = /^\s/.test(after) ? 1 : 0;
	const put = `${lead}@${name}${gap ? "" : " "}`;
	return {
		text: `${before}${put}${after}`,
		caret: from + put.length + gap,
	};
}

/**
 * Asks a room's box to mention `name`: the open box puts it at its caret (at the end when it is not
 * the one being typed in) and takes the focus; without a box the draft takes it at the end.
 */
export function mentionInto(room: string, name: string): void {
	const listening = mentioners.get(room);
	if (listening && listening.size > 0) {
		for (const listener of listening) listener(name);
		return;
	}
	keepDraft(room, withMention(draftOf(room), name).text);
}

/** Forgets every draft. */
export function clearDrafts(): void {
	drafts.clear();
	replies.clear();
	cards.emit();
}
