// What knights did with the notes, as the chat shows it: undoing it takes no word of the person away.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { PocketAct, RoomMessage } from "../src/api-types.ts";
import { noteSets } from "./lib/pocket-acts.ts";
import { PocketBook } from "./lib/pocket-book.ts";
import { changeOf, redo, settle, undo } from "./lib/pocket-undo.ts";
import {
	deviceStorage,
	type PocketServer,
	pocketServer,
	uuid,
} from "./pocket-fixture.ts";
import { tables } from "./pocket-histories.ts";

let server: PocketServer;
let fetcher: { mockRestore(): void };
const books: PocketBook[] = [];
beforeAll(() => {
	fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		return (
			(await server.answer(url.pathname.slice(1), url.searchParams, init)) ??
			Response.json({}, { status: 404 })
		);
	}) as typeof fetch);
});
afterEach(() => {
	for (const book of books.splice(0)) book.close();
});
afterAll(() => fetcher.mockRestore());

const N = uuid(1);
/** A notebook that has read its notes; what is typed in it waits until it is told to go. */
const open = async (body: string, words: object = {}) => {
	server = pocketServer([{ body, ...words }]);
	return another();
};
/** Another page of the same login. */
const another = async (ids = [N]) => {
	const book = new PocketBook({
		owner: "owner",
		storage: deviceStorage(),
		quiet: 60_000,
		retry: 60_000,
	});
	books.push(book);
	await book.refresh(ids);
	return book;
};
const read = (book: PocketBook) => book.refresh([N]);
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await Bun.sleep(2);
	}
};
const body = (book: PocketBook) => book.paper(N)?.body;
const saved = async (book: PocketBook) => {
	await until(() => book.paper(N)?.state === "saved", "saved");
	return server.notes.get(N);
};

// ── Undo ──

test("undo puts back what the knight changed and keeps what the person wrote since, sent or not", async () => {
	const book = await open("One\nTwo\nThree");
	const act = server.knight("edit", N, {
		title: "Plan",
		body: "One\n2\nThree",
	});
	server.change(N, { body: "One, later\n2\nThree" });
	await read(book);
	book.edit(N, { body: `${body(book)}\nnot sent yet` });
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	const back = "One, later\nTwo\nThree\nnot sent yet";
	expect(book.paper(N)).toMatchObject({ title: "", body: back });
	expect((await saved(book))?.body).toBe(back);

	const writes = server.writes().length;
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe(back);
	expect(server.writes()).toHaveLength(writes);
	// The same, the other way.
	expect(await redo(book, [act])).toEqual({ kind: "done" });
	expect(await saved(book)).toMatchObject({
		title: "Plan",
		body: "One, later\n2\nThree\nnot sent yet",
	});
});

test("a ticked box is no rewrite: undo keeps the ticks on the lines that stay, each on its own line", async () => {
	const book = await open("- [ ] Milk\n- [ ] Milk\n- [ ] Ink");
	const act = server.knight("edit", N, {
		body: "- [ ] Milk\n- [ ] Milk\n- [ ] Black ink\n- [ ] Lamp",
	});
	server.change(N, {
		body: "- [ ] Milk\n- [x] Milk\n- [x] Black ink\n- [ ] Lamp",
	});
	await read(book);
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("- [ ] Milk\n- [x] Milk\n- [ ] Ink");
	// What the knight ticked is taken back like any change of it, unless the person ticked it since.
	const ticks = await open("- [ ] Milk\n- [x] Ink");
	const ticked = server.knight("edit", N, { body: "- [x] Milk\n- [ ] Ink" });
	await read(ticks);
	expect(await undo(ticks, [ticked])).toEqual({ kind: "done" });
	expect(body(ticks)).toBe("- [ ] Milk\n- [x] Ink");
	// In a fenced block a box is a text like any other.
	const code = await open("```\n- [ ] a\n```\nEnd");
	const inside = server.knight("edit", N, { body: "```\n- [ ] b\n```\nEnd" });
	server.change(N, { body: "```\n- [x] b\n```\nEnd" });
	await read(code);
	expect((await undo(code, [inside])).kind).toBe("clash");
	expect(body(code)).toBe("```\n- [x] b\n```\nEnd");
});

test("where the person rewrote the same paragraph nothing is touched, and only its earlier text is offered", async () => {
	const book = await open("Room\nThe captain\nThe lamp", { title: "Night" });
	const act = server.knight("edit", N, {
		body: "Room\nThe captain with a key\nA lamp",
	});
	server.change(N, { body: "Room\nNo captain at all\nA lamp" });
	await read(book);
	const writes = server.writes().length;
	expect(await undo(book, [act])).toEqual({
		kind: "clash",
		earlier: { body: "The captain" },
	});
	expect(body(book)).toBe("Room\nNo captain at all\nA lamp");
	expect(server.writes()).toHaveLength(writes);
	const titled = server.knight("edit", N, { title: "Night two" });
	server.change(N, { title: "Mine" });
	await read(book);
	expect(await undo(book, [titled])).toEqual({
		kind: "clash",
		earlier: { title: "Night" },
	});
	expect(book.paper(N)?.title).toBe("Mine");
});

test("several things done with one note are undone from the newest, and the person's own later choice stays", async () => {
	const book = await open("One\nTwo");
	const acts = [
		server.knight("edit", N, { body: "1\nTwo", color: "sky" }),
		server.knight("edit", N, { body: "1\n2", pinned: true }),
		server.knight("archive", N),
	];
	await read(book);
	expect(await undo(book, acts)).toEqual({ kind: "done" });
	expect(book.paper(N)).toMatchObject({
		body: "One\nTwo",
		color: "vellum",
		pinned: false,
		archived: false,
	});
	await saved(book);
	expect(await redo(book, acts)).toEqual({ kind: "done" });
	expect(book.paper(N)).toMatchObject({
		body: "1\n2",
		color: "sky",
		pinned: true,
		archived: true,
	});
	book.edit(N, { color: "rose" });
	expect(await undo(book, acts)).toEqual({ kind: "done" });
	expect(book.paper(N)?.color).toBe("rose");
});

test("undoing a new note archives it with all that was written on it, and undoing twice asks for nothing more", async () => {
	const book = await open("Older");
	const made = server.knight("create", "", { body: "New" });
	await book.refresh([made.note]);
	book.edit(made.note, { body: "New, and mine" });
	expect(await undo(book, [made])).toEqual({ kind: "done" });
	await until(() => book.paper(made.note)?.state === "saved", "archived");
	expect(server.notes.get(made.note)).toMatchObject({ body: "New, and mine" });
	expect(server.notes.get(made.note)?.archivedAt).not.toBeNull();
	const writes = server.writes().length;
	await undo(book, [made]);
	expect(server.writes()).toHaveLength(writes);
	await redo(book, [made]);
	expect(book.paper(made.note)?.archived).toBe(false);
});

test("undo waits for the word being composed, and then keeps it", async () => {
	const book = await open("One\nTwo");
	const act = server.knight("edit", N, { body: "One\n2" });
	await read(book);
	book.hold(N);
	const undone = undo(book, [act]);
	await Bun.sleep(20);
	expect(body(book)).toBe("One\n2");
	book.edit(N, { body: "One \u4f60\u597d\n2" });
	book.release(N);
	expect(await undone).toEqual({ kind: "done" });
	expect(body(book)).toBe("One \u4f60\u597d\nTwo");
});

test("undo reads the knight's change first when the page has not seen it, and leaves a note that waits for a choice alone", async () => {
	const book = await open("One\nTwo");
	book.edit(N, { body: "One\nTwo\nmine" });
	const act = server.knight("edit", N, { body: "One\n2" });
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("One\nTwo\nmine");
	expect((await saved(book))?.body).toBe("One\nTwo\nmine");

	const torn = await open("One\nTwo");
	torn.edit(N, { body: "One\nTwo by me" });
	const other = server.knight("edit", N, { body: "One\n2" });
	expect(await undo(torn, [other])).toEqual({ kind: "choose" });
	expect(torn.paper(N)).toMatchObject({
		state: "clash",
		body: "One\nTwo by me",
		theirs: { body: "One\n2" },
	});
});

test("a request that fails takes no word away, and the same press later still works", async () => {
	const book = await open("One\nTwo");
	const act = server.knight("edit", N, { body: "One\n2" });
	await read(book);
	book.edit(N, { body: "One\n2\nmine" });
	server.down = true;
	await expect(undo(book, [act])).rejects.toThrow();
	expect(body(book)).toBe("One\n2\nmine");
	server.down = false;
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	// The undo itself is kept here while the server is away; only the word on the act is missing.
	server.down = true;
	await expect(settle(book, [act.id], "undone")).rejects.toThrow();
	expect(body(book)).toBe("One\nTwo\nmine");
	server.down = false;
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(await settle(book, [act.id], "undone")).toMatchObject([
		{ id: act.id, settled: "undone" },
	]);
	expect((await saved(book))?.body).toBe("One\nTwo\nmine");
});

test("what was undone while the word on it got lost is not undone again, also where the person wrote in its place", async () => {
	const book = await open("One");
	const act = server.knight("edit", N, { body: "One\nadded" });
	await read(book);
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	server.down = true;
	await expect(settle(book, [act.id], "undone")).rejects.toThrow();
	server.down = false;
	// By the text alone this could be the knight's line, written anew.
	book.edit(N, { body: "One\nmine" });
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("One\nmine");
	await settle(book, [act.id], "undone");

	// Once the word is kept, the act can be put back and undone as before.
	book.edit(N, { body: "One" });
	expect(await redo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("One\nadded");
	await settle(book, [act.id], "kept");
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("One");
});

test("a page opened later finds words that are back already, and an undo of a tick still takes the tick", async () => {
	const book = await open("One\nTwo");
	const act = server.knight("edit", N, { body: "One\n2" });
	server.change(N, { body: "One\nTwo\nmine" });
	await read(book);
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("One\nTwo\nmine");

	// Not when the knight's line only stands beside one the person changed.
	const near = await open("One\nTwo");
	const added = server.knight("edit", N, { body: "One\nadded\nTwo" });
	server.change(N, { body: "One\nadded\nTwo, later" });
	await read(near);
	expect(await undo(near, [added])).toEqual({ kind: "done" });
	expect(body(near)).toBe("One\nTwo, later");

	const list = await open("- [ ] Tea");
	const tick = server.knight("edit", N, { body: "- [x] Tea" });
	await read(list);
	expect(await undo(list, [tick])).toEqual({ kind: "done" });
	expect(body(list)).toBe("- [ ] Tea");
});

/** Plays each change a knight can make of a note against each change of the person; what went wrong. */
async function table(way: "undo" | "redo") {
	const wrong: string[] = [];
	let played = 0;
	for (const { before, after, all } of tables(way)) {
		server = pocketServer(all.map(() => ({ body: before })));
		const ids = [...server.notes.keys()];
		const acts = ids.map((id, at) => {
			const act = server.knight("edit", id, { body: after });
			if (way === "redo") act.settled = "undone";
			server.change(id, { body: all[at]?.now });
			return act;
		});
		const book = await another(ids);
		for (const [at, act] of acts.entries()) {
			const { kind } = await (way === "undo" ? undo : redo)(book, [act]);
			const is = book.paper(act.note)?.body ?? "";
			played += 1;
			if (!all[at]?.judge(kind, is))
				wrong.push(
					JSON.stringify([before, after, all[at]?.now, kind, is]).slice(1, -1),
				);
		}
		book.close();
	}
	expect(played).toBeGreaterThan(3000);
	return wrong;
}

test("whatever a knight did with a row and whatever the person changed, undo takes it back or says why not", async () => {
	expect(await table("undo")).toEqual([]);
}, 60_000);

test("whatever the person changed since the undo, taking it back does the knight's change again or says why not", async () => {
	expect(await table("redo")).toEqual([]);
}, 60_000);

test("an undo pressed over words that stand again already puts none of them in twice", async () => {
	const book = await open("A\nB\nC");
	const act = server.knight("edit", N, { body: "A\nC" });
	server.change(N, { body: "A2\nB\nC" });
	await read(book);
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("A2\nB\nC");

	const again = await open("A\nC");
	const put = server.knight("edit", N, { body: "A\nB\nC" });
	put.settled = "undone";
	server.change(N, { body: "A2\nB\nC" });
	await read(again);
	expect(await redo(again, [put])).toEqual({ kind: "done" });
	expect(body(again)).toBe("A2\nB\nC");

	// Of two that he took out, one was written on since it stands again.
	const two = await open("A\nB\nC\nD");
	const both = server.knight("edit", N, { body: "A\nD" });
	server.change(N, { body: "A\nB, later\nC\nD" });
	await read(two);
	expect(await undo(two, [both])).toEqual({ kind: "done" });
	expect(body(two)?.split("\n").sort().join("|")).toBe("A|B|B, later|C|D");
});

test("of two items that read the same, undo leaves the one whose box the person ticked", async () => {
	const book = await open("- [ ] Milk");
	const act = server.knight("edit", N, { body: "- [ ] Milk\n- [ ] Milk" });
	for (const now of ["- [ ] Milk\n- [x] Milk", "- [x] Milk\n- [ ] Milk"]) {
		server.change(N, { body: now });
		await read(book);
		expect(await undo(book, [act])).toEqual({ kind: "done" });
		expect(body(book)).toBe("- [x] Milk");
		await saved(book);
		await settle(book, [act.id], "undone");
	}
});

test("a paragraph the person took out beside the knight's is not one he rewrote", async () => {
	const book = await open("A\n\nB\n\nC");
	const act = server.knight("edit", N, { body: "A\n\nB\n\nK\n\nC" });
	server.change(N, { body: "A\n\nB\n\nK" });
	await read(book);
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("A\n\nB");
});

test("undo takes no fence or rule of the person's for the knight's, and finds the knight's block where it was moved to", async () => {
	const block = (word: string) => `\`\`\`\n${word}\n\`\`\``;
	const book = await open("A\n\nB\n\nC");
	const act = server.knight("edit", N, {
		body: `A\n\n${block("his")}\n\nB\n\nC`,
	});
	const mine = `A\n\nB\n\nC\n\n${block("mine")}`;
	server.change(N, { body: mine });
	await read(book);
	await undo(book, [act]);
	expect(body(book)).toBe(mine);

	const other = await open("A\n\nB\n\nC");
	const moved = server.knight("edit", N, {
		body: `A\n\n${block("his")}\n\nB\n\nC`,
	});
	server.change(N, { body: `A\n\nB\n\n${block("his")}\n\nC, later` });
	await read(other);
	expect(await undo(other, [moved])).toEqual({ kind: "done" });
	expect(body(other)).toBe("A\n\nB\n\nC, later");
});

test("blank lines the knight took out come back, also beside what the person wrote since", async () => {
	const book = await open("A\n\nB\n\nC\n");
	const act = server.knight("edit", N, { body: "A\nB\nC" });
	server.change(N, { body: "A\nB, later\nC\n\nD" });
	await read(book);
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("A\n\nB, later\n\nC\n\nD\n");
});

test("a box the knight ticked on an item the person has reworded is left alone, and the card says so", async () => {
	const book = await open("- [ ] Tea\nEnd");
	const act = server.knight("edit", N, { body: "- [x] Tea\nEnd" });
	server.change(N, { body: "- [x] Green tea\nEnd" });
	await read(book);
	expect(await undo(book, [act])).toEqual({
		kind: "clash",
		earlier: { body: "- [ ] Tea" },
	});
	expect(body(book)).toBe("- [x] Green tea\nEnd");

	// Nor is the rest of what was done with it undone alone.
	const more = await open("- [ ] Tea\nEnd");
	const both = server.knight("edit", N, { body: "- [x] Tea\nEnd\nadded" });
	server.change(N, { body: "- [x] Green tea\nEnd\nadded" });
	await read(more);
	expect(await undo(more, [both])).toEqual({
		kind: "clash",
		earlier: { body: "- [ ] Tea" },
	});
	expect(body(more)).toBe("- [x] Green tea\nEnd\nadded");
});

test("a note the knight made and went on with comes back with the person's words on it", async () => {
	const book = await open("Older");
	const made = server.knight("create", "", { title: "Trip", body: "One\nTwo" });
	const id = made.note;
	const more = server.knight("edit", id, { title: "Trip two", body: "One\n2" });
	await book.refresh([id]);
	book.edit(id, { title: "My trip", body: "One\nmine" });
	expect(await undo(book, [made, more])).toEqual({ kind: "done" });
	await settle(book, [made.id, more.id], "undone");
	expect(book.paper(id)?.archived).toBe(true);
	expect(await redo(book, [made, more])).toEqual({ kind: "done" });
	expect(book.paper(id)).toMatchObject({
		title: "My trip",
		body: "One\nmine",
		archived: false,
	});
});

test("acts are put back in the order they were done in", async () => {
	const book = await open("One");
	const acts = ["Two", "Three"].map((body) =>
		server.knight("edit", N, { body }),
	);
	await read(book);
	await undo(book, acts);
	expect(body(book)).toBe("One");
	await redo(book, acts);
	expect(body(book)).toBe("Three");
});

// ── What the page remembers of an undo whose word got lost ──

const lose = async (book: PocketBook, act: PocketAct) => {
	server.down = true;
	await expect(settle(book, [act.id], "undone")).rejects.toThrow();
	server.down = false;
};

test("an undo pressed again sends what still waits here", async () => {
	const book = await open("One\nTwo");
	const act = server.knight("edit", N, { body: "One\n2" });
	await read(book);
	await changeOf(book, act.id);
	server.down = true;
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	await until(() => book.paper(N)?.state === "unsent", "not sent");
	server.down = false;
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect((await saved(book))?.body).toBe("One\nTwo");
});

test("an undo that another page took back is made again, also before this one has heard of it", async () => {
	const book = await open("One\nTwo");
	const act = server.knight("edit", N, { body: "One\n2" });
	await read(book);
	await undo(book, [act]);
	await lose(book, act);
	await saved(book);
	const other = await another();
	expect(await undo(other, [act])).toEqual({ kind: "done" });
	await settle(other, [act.id], "undone");
	await redo(other, [act]);
	await settle(other, [act.id], "kept");
	await saved(other);
	expect(server.notes.get(N)?.body).toBe("One\n2");
	expect(await undo(book, [{ ...act, settled: null }])).toEqual({
		kind: "done",
	});
	expect((await saved(book))?.body).toBe("One\nTwo");
});

test("an undo that another page took back and wrote on is not taken as done, though the word on it reads as before", async () => {
	const book = await open("One");
	const act = server.knight("edit", N, { body: "One\nadded" });
	act.settled = "kept";
	await read(book);
	await undo(book, [act]);
	await lose(book, act);
	await saved(book);
	const other = await another();
	await undo(other, [act]);
	await redo(other, [act]);
	await settle(other, [act.id], "kept");
	other.edit(N, { body: "One\nadded, and more" });
	other.flush(N);
	await saved(other);
	expect(await undo(book, [act])).toEqual({ kind: "clash", earlier: {} });
	expect(body(book)).toBe("One\nadded, and more");
});

test("an undo is made again where the person wrote the knight's line anew", async () => {
	const book = await open("One\nTwo");
	const act = server.knight("edit", N, { body: "One\n2" });
	await read(book);
	await undo(book, [act]);
	await lose(book, act);
	book.edit(N, { body: "One\n2" });
	expect(await undo(book, [act])).toEqual({ kind: "done" });
	expect(body(book)).toBe("One\nTwo");
});

test("an undo that met a newer text is not taken as done once the person chose that text", async () => {
	const book = await open("One");
	const act = server.knight("edit", N, { body: "One\nadded" });
	await read(book);
	server.change(N, { body: "One\nadded, and more" });
	await undo(book, [act]);
	await until(() => book.paper(N)?.state === "clash", "both texts");
	await lose(book, act);
	expect(await undo(book, [act])).toEqual({ kind: "choose" });
	book.choose(N, "theirs");
	expect(await undo(book, [act])).toEqual({ kind: "clash", earlier: {} });
	expect(body(book)).toBe("One\nadded, and more");
});

test("the word on an act once kept, nothing is remembered of it", async () => {
	const book = await open("One");
	const act = server.knight("edit", N, { body: "One\nadded" });
	act.settled = "kept";
	await read(book);
	await undo(book, [act]);
	await saved(book);
	await settle(book, [act.id], "undone");
	// Another page put it back, and the person went on with it.
	server.change(N, { body: "One\nadded, and more" });
	act.settled = "kept";
	await read(book);
	expect(await undo(book, [act])).toEqual({ kind: "clash", earlier: {} });
	expect(body(book)).toBe("One\nadded, and more");
});

// ── Where the cards stand ──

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
