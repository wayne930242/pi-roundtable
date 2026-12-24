// Where the cards of what knights did with the notes stand in the chat.
import { expect, test } from "bun:test";
import type { PocketAct, RoomMessage } from "../src/api-types.ts";
import { noteSets } from "./lib/pocket-acts.ts";
import { uuid } from "./pocket-fixture.ts";

/** A time by its minutes, also half ones, which `Date.UTC` would cut off. */
const minute = (n: number) =>
	new Date(Date.UTC(2026, 9, 12, 1) + n * 60_000).toISOString();
const said = (
	id: number,
	kind: "owner" | "agent" | "integration",
	more: Partial<RoomMessage> = {},
): RoomMessage => ({
	id,
	room: "app:agent.scout",
	kind,
	...(kind === "agent" && { agent: "scout" }),
	author: kind,
	text: "",
	files: [],
	at: minute(id),
	...more,
});
let made = 0;
const did = (
	note: number,
	at: number,
	more: Partial<PocketAct> = {},
): PocketAct => {
	made += 1;
	return {
		id: uuid(5000 + made),
		note: uuid(note),
		kind: "edit",
		fields: ["body"],
		agent: "scout",
		caller: null,
		place: "app:agent.scout",
		at: minute(at + 0.5),
		fromVersion: 1,
		toVersion: 2,
		settled: null,
		...more,
	};
};
const placed = (
	acts: PocketAct[],
	messages: RoomMessage[],
	room: { more?: boolean; typing?: boolean } = {},
) =>
	noteSets(acts, { messages, more: false, typing: false, ...room }).map(
		({ after, alone, cards }) => [
			alone ? "alone" : "answer",
			after,
			cards.map(({ note }) => Number(note.slice(-12))),
		],
	);

test("a card stands below the message its turn ended with, whatever was said meanwhile", () => {
	const talk = [
		said(1, "owner"),
		said(3, "owner", { delivery: "steered" }),
		said(4, "agent"),
		said(6, "agent"),
	];
	expect(placed([did(1, 1, { reply: 6 })], talk)).toEqual([["answer", 6, [1]]]);
	// Its answer is not here yet, or not loaded: the card waits for it.
	expect(placed([did(1, 7, { reply: 9 })], talk)).toEqual([]);
	expect(placed([did(1, 0, { reply: 0 })], talk, { more: true })).toEqual([]);
});

test("a run that posted nothing gets a line of its own, at its time", () => {
	const talk = [said(1, "owner"), said(2, "agent"), said(8, "agent")];
	expect(placed([did(1, 4, { reply: null })], talk)).toEqual([
		["alone", 2, [1]],
	]);
	// Two runs are two lines.
	const quiet = [2, 30].map((at) => did(1, at, { reply: null }));
	expect(placed(quiet, talk.slice(0, 2))).toHaveLength(2);
});

test("while the answer is not known, the knight's next one counts, unless another turn began before it", () => {
	const asked = [said(1, "owner"), said(4, "agent")];
	expect(placed([did(1, 1)], asked)).toEqual([["answer", 4, [1]]]);
	expect(
		placed(
			[did(1, 1)],
			[
				said(2, "agent", { agent: "guide" }),
				said(3, "agent", {
					intercom: {
						kind: "ask",
						peer: { name: "guide", displayName: "Guide" },
					} as never,
				}),
				said(5, "agent"),
			],
		),
	).toEqual([["answer", 5, [1]]]);
	expect(
		placed([did(1, 1)], [said(1, "agent"), said(3, "owner"), said(4, "agent")]),
	).toEqual([["alone", 1, [1]]]);
	// Nothing jumps from line to card while the knight still works.
	const working = [said(1, "owner")];
	expect(placed([did(1, 1)], working, { typing: true })).toEqual([]);
	expect(placed([did(1, 1)], working)).toEqual([["alone", 1, [1]]]);
});

test("what was done before the first message that is loaded waits for the older ones, and does not outlive a new start", () => {
	const later = [said(5, "owner"), said(6, "agent")];
	const early = did(1, 2, { reply: null });
	expect(placed([early], later, { more: true })).toEqual([]);
	expect(placed([early], later)).toEqual([["alone", 0, [1]]]);
	const fresh = said(5, "owner", {
		kind: "system",
		text: "Conversation started over",
	});
	expect(placed([early], [fresh, ...later.slice(1)])).toEqual([]);
});

test("one card for each note of a turn, and only the newest card of a note is the note's", () => {
	const talk = [said(1, "owner"), said(3, "agent"), said(6, "agent")];
	const acts = [
		did(1, 1, { reply: 3 }),
		did(2, 1, { reply: 3 }),
		did(1, 2, { reply: 3 }),
		did(1, 5, { reply: 6 }),
	];
	const sets = noteSets(acts, { messages: talk, more: false, typing: false });
	expect(
		sets.map(({ cards }) =>
			cards.map(({ note, acts, newest }) => [note, acts.length, newest]),
		),
	).toEqual([
		[
			[uuid(1), 2, false],
			[uuid(2), 1, true],
		],
		[[uuid(1), 1, true]],
	]);
});
