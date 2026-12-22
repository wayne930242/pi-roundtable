import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { APP_PROTOCOL_VERSION } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { PocketBook } from "./lib/pocket-book.ts";
import { forgetNotes } from "./lib/pocket-device.ts";
import { mergeText, moveCaret } from "./lib/pocket-merge.ts";
import { tell } from "./lib/pocket-tell.ts";
import { blocksOf, retype } from "./lib/pocket-text.ts";
import {
	deviceStorage,
	type PocketServer,
	pocketServer,
	uuid,
} from "./pocket-fixture.ts";

let server: PocketServer;
let device: Storage;
let fetcher: { mockRestore(): void };
let books: PocketBook[] = [];
const QUIET = 20;

const open = (owner = "owner") => {
	const book = new PocketBook({
		owner,
		storage: device,
		quiet: QUIET,
		retry: 15,
	});
	books.push(book);
	return book;
};
const until = async (done: () => boolean, what = "the book settles") => {
	const end = Date.now() + 1500;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await Bun.sleep(2);
	}
};
const saved = (book: PocketBook, id: string) =>
	until(() => book.paper(id)?.state === "saved", "saved");
const only = (book: PocketBook) => {
	const [paper] = book.papers();
	if (!paper) throw new Error("no paper");
	return paper;
};
const stored = (id: string) => server.notes.get(id);
const copies = () => Array.from({ length: device.length }, (_, i) => i).length;

beforeEach(() => {
	server = pocketServer();
	device = deviceStorage();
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
	for (const book of books) book.close();
	books = [];
	fetcher.mockRestore();
});

test("a captured note is there at once, is saved in the background, and then leaves the device", async () => {
	const book = open();
	const id = book.add("Milk\nand bread");
	expect(only(book)).toMatchObject({
		id,
		body: "Milk\nand bread",
		state: "saving",
	});
	expect(copies()).toBe(1);
	await saved(book, id);
	expect(stored(id)?.body).toBe("Milk\nand bread");
	expect(copies()).toBe(0);
	expect(server.writes().map((call) => call.method)).toEqual(["PUT"]);
});

test("a note captured out of reach survives a reload and is sent once, under its own id", async () => {
	server.down = true;
	const first = open();
	const id = first.add("Call the plumber");
	await until(() => first.paper(id)?.state === "unsent", "unsent");
	first.close();

	const book = open();
	expect(only(book)).toMatchObject({
		id,
		body: "Call the plumber",
		state: "unsent",
	});
	server.down = false;
	book.wake();
	await saved(book, id);
	expect([...server.notes.keys()]).toEqual([id]);
	expect(copies()).toBe(0);
});

test("a note whose saved answer was lost is not made twice, and what was typed since is kept", async () => {
	server.lose = 1;
	const book = open();
	const id = book.add("First words");
	await until(() => server.notes.size === 1, "the note arrived");
	book.edit(id, { body: "First words, and more" });
	await saved(book, id);
	expect(server.notes.size).toBe(1);
	expect(stored(id)).toMatchObject({ body: "First words, and more" });
	expect(book.paper(id)?.body).toBe("First words, and more");
});

test("an edit whose answer was lost is known as this device's own, also after a reload", async () => {
	const { id } = server.put({ body: "One" });
	const first = open();
	await first.load();
	server.lose = 1;
	first.edit(id, { body: "One two" });
	await until(() => stored(id)?.body === "One two", "the edit arrived");
	first.edit(id, { body: "One two three" });
	first.close();
	const book = open();
	await book.load();
	book.wake();
	await saved(book, id);
	expect(book.paper(id)).toMatchObject({ body: "One two three" });
	expect(stored(id)?.body).toBe("One two three");
});

test("another login on the device, or none, leaves no copy behind, and a closed book writes none", async () => {
	server.down = true;
	const book = open();
	book.add("Private");
	forgetNotes("owner", device);
	expect(copies()).toBe(1);
	forgetNotes("someone-else", device);
	expect(copies()).toBe(0);
	const id = book.add("Private too");
	book.close();
	forgetNotes(undefined, device);
	book.edit(id, { body: "Late" });
	expect(copies()).toBe(0);
	expect(open("someone-else").papers()).toEqual([]);
});

test("a device that cannot keep the note says so, and still sends it", async () => {
	device = deviceStorage(10);
	server.down = true;
	const book = open();
	const id = book.add("Longer than there is room for");
	await until(() => book.paper(id)?.state === "unsent", "unsent");
	expect(book.paper(id)?.kept).toBe(false);
	server.down = false;
	book.wake();
	await saved(book, id);
	expect(stored(id)?.body).toBe("Longer than there is room for");
});

test("typing is saved once it rests, and the newest words win over an answer on its way", async () => {
	const { id } = server.put({ body: "A" });
	const book = open();
	await book.load();
	const { promise, resolve } = Promise.withResolvers<void>();
	server.hold = promise;
	for (const body of ["Ab", "Abc", "Abcd"]) {
		book.edit(id, { body });
		await Bun.sleep(2);
	}
	expect(book.paper(id)?.state).toBe("saving");
	await until(() => server.writes().length === 1, "one save");
	expect(server.writes()[0]?.body).toEqual({ version: 1, body: "Abcd" });
	book.edit(id, { body: "Abcde" });
	server.hold = undefined;
	resolve();
	await Bun.sleep(5);
	expect(book.paper(id)?.body).toBe("Abcde");
	await saved(book, id);
	expect(stored(id)?.body).toBe("Abcde");
	expect(server.writes()).toHaveLength(2);
});

test("leaving a note saves it without waiting for the typing to rest", async () => {
	const { id } = server.put({ body: "A" });
	const book = open();
	await book.load();
	book.edit(id, { title: "Named" });
	book.flush(id);
	expect(server.writes()).toHaveLength(1);
	await saved(book, id);
	// A new colour sends no words, so it cannot touch their bytes.
	book.edit(id, { color: "rose" });
	book.flush(id);
	await saved(book, id);
	expect(server.writes().at(-1)?.body).toEqual({ version: 2, color: "rose" });
});

test("two devices that changed different paragraphs both keep their words", async () => {
	const { id } = server.put({ title: "Trip", body: "One\nTwo\nThree" });
	const book = open();
	await book.load();
	server.change(id, { title: "Trip north", body: "One\nTwo\nThree, seen" });
	book.edit(id, { body: "One, packed\nTwo\nThree" });
	await saved(book, id);
	const both = { title: "Trip north", body: "One, packed\nTwo\nThree, seen" };
	expect(book.paper(id)).toMatchObject(both);
	expect(stored(id)).toMatchObject(both);
});

for (const choice of ["mine", "theirs", "both"] as const) {
	test(`the same paragraph changed twice keeps both texts until the person chooses ${choice}`, async () => {
		const { id } = server.put({ body: "Meet at noon" });
		const book = open();
		await book.load();
		server.change(id, { body: "Meet at one" });
		book.edit(id, { body: "Meet at two" });
		await until(() => book.paper(id)?.state === "clash", "a clash");
		expect(book.paper(id)).toMatchObject({
			body: "Meet at two",
			theirs: { body: "Meet at one" },
		});
		expect(stored(id)?.body).toBe("Meet at one");
		// Typing goes on, and neither text is lost by it or by a reload.
		book.edit(id, { body: "Meet at two sharp" });
		book.close();
		const next = open();
		await next.load();
		await until(() => next.paper(id)?.state === "clash", "still a clash");
		expect(next.paper(id)?.body).toBe("Meet at two sharp");
		next.choose(id, choice);
		await saved(next, id);
		await until(
			() => next.papers().every((paper) => paper.state === "saved"),
			"all saved",
		);
		const bodies = [...server.notes.values()].map((note) => note.body);
		expect(bodies).toEqual(
			choice === "mine"
				? ["Meet at two sharp"]
				: choice === "theirs"
					? ["Meet at one"]
					: ["Meet at one", "Meet at two sharp"],
		);
	});
}

test("while a word is being composed nothing changes under it; what came waits", async () => {
	const { id } = server.put({ body: "One\nTwo" });
	const book = open();
	await book.load();
	book.hold(id);
	server.change(id, { body: "One\nTwo\nThree" });
	await book.refresh([id]);
	expect(book.paper(id)?.body).toBe("One\nTwo");
	book.edit(id, { body: "One \u4f60\u597d\nTwo" });
	book.release(id);
	expect(book.paper(id)?.body).toBe("One \u4f60\u597d\nTwo\nThree");
	await saved(book, id);
	expect(stored(id)?.body).toBe("One \u4f60\u597d\nTwo\nThree");
});

test("what another device changed, archived or put on a task arrives; an older answer does not undo it", async () => {
	const a = server.put({ body: "A" });
	const b = server.put({ body: "B" });
	const book = open();
	await book.load();
	server.change(a.id, { body: "A again" });
	server.change(b.id, { archivedAt: "2026-10-12T02:00:00.000000Z" });
	await book.refresh([a.id, b.id]);
	expect(book.papers().map((paper) => paper.body)).toEqual(["A again"]);
	expect(book.papers({ archived: true }).map((paper) => paper.id)).toEqual([
		b.id,
	]);
	const now = server.notes.get(a.id);
	server.notes.set(a.id, { ...a, body: "An older answer" });
	await book.refresh([a.id]);
	expect(book.paper(a.id)?.body).toBe("A again");
	// A task moves without a new version of the note.
	if (now)
		server.notes.set(a.id, {
			...now,
			tasks: [
				{
					id: uuid(77),
					title: "Do A",
					status: "completed",
					assignee: null,
					progress: "",
				},
			],
		});
	await book.refresh([a.id]);
	expect(book.paper(a.id)?.tasks[0]?.status).toBe("completed");
});

test("archiving is undone by restoring, and neither loses words typed just before", async () => {
	const { id } = server.put({ body: "A" });
	const book = open();
	await book.load();
	book.edit(id, { body: "A, last words" });
	book.archive(id);
	expect(book.papers()).toEqual([]);
	await saved(book, id);
	expect(stored(id)).toMatchObject({ body: "A, last words" });
	expect(stored(id)?.archivedAt).not.toBeNull();
	book.restore(id);
	expect(book.papers()).toHaveLength(1);
	await saved(book, id);
	expect(stored(id)?.archivedAt).toBeNull();
});

test("a note too long to save stays here and is not sent", async () => {
	const { id } = server.put({ body: "A" });
	const book = open();
	await book.load();
	book.edit(id, { body: "\u9577".repeat(22_000) });
	book.flush(id);
	expect(book.paper(id)?.state).toBe("refused");
	expect(server.writes()).toEqual([]);
	book.edit(id, { body: "Short again" });
	await saved(book, id);
});

test("pinned notes come first, then the newest, page after page, and a search asks for what is not here", async () => {
	for (let n = 1; n <= 34; n += 1) server.put({ body: `Note ${n}` });
	server.put({ body: "Pinned", pinned: true });
	const book = open();
	await book.load();
	expect(book.papers()).toHaveLength(30);
	expect(
		book
			.papers()
			.slice(0, 2)
			.map((paper) => paper.body),
	).toEqual(["Pinned", "Note 34"]);
	expect(book.more()).toBe(true);
	expect(book.papers({ q: "note 1" }).map((paper) => paper.body)).not.toContain(
		"Note 1",
	);
	await book.load({ q: "note 1" });
	expect(book.papers({ q: "NOTE 1" }).map((paper) => paper.body)).toContain(
		"Note 1",
	);
	await book.load({ next: true });
	expect(book.papers()).toHaveLength(35);
	expect(book.more()).toBe(false);
});

test("a wall that could not be read is read again by itself", async () => {
	server.put({ body: "Kept elsewhere" });
	server.down = true;
	const book = open();
	await book.load();
	expect(book.listing()).toBe("failed");
	server.down = false;
	await until(() => book.listing() === "ready", "the wall is read");
	expect(only(book).body).toBe("Kept elsewhere");
});

test("a merge keeps every line either side wrote, and takes an untouched side as it is", () => {
	expect(mergeText("a\nb\nc", "a\nB\nc", "a\nb\nc\nd")).toBe("a\nB\nc\nd");
	// Next to each other is not on top of each other.
	expect(mergeText("a\nb", "A\nb", "a\nB")).toBe("A\nB");
	expect(mergeText("a", "a\nmine", "a\ntheirs")).toBe("a\ntheirs\nmine");
	// What this device put in and did not hear back about is not put in twice.
	expect(mergeText("a", "a\nmine", "a\nmine\ntheirs")).toBe("a\nmine\ntheirs");
	expect(mergeText("a\nb", "a\nx", "a\ny")).toBeUndefined();
	expect(mergeText("a\nb", "a\nsame", "a\nsame")).toBe("a\nsame");
	expect(mergeText("a\nb\nc", "a\nc", "a\nb, kept\nc")).toBeUndefined();
	let seed = 7;
	const random = (below: number) => {
		seed = (seed * 48_271) % 2_147_483_647;
		return seed % below;
	};
	const edited = (lines: string[], mark: string) =>
		lines.flatMap((line, at) => {
			const roll = random(10);
			if (roll === 0) return [`${mark}${at}`];
			if (roll === 1) return [line, `${mark}+${at}`];
			return roll === 2 && lines.length > 2 ? [] : [line];
		});
	for (let round = 0; round < 400; round += 1) {
		const base = Array.from(
			{ length: 1 + random(8) },
			(_, at) => `line ${at % 3}`,
		);
		const mine = edited(base, "m");
		const theirs = edited(base, "t");
		const [b, m, t] = [base, mine, theirs].map((one) => one.join("\n")) as [
			string,
			string,
			string,
		];
		expect(mergeText(b, m, b)).toBe(m);
		expect(mergeText(b, b, t)).toBe(t);
		const merged = mergeText(b, m, t)?.split("\n");
		if (!merged) continue;
		for (const line of [...mine, ...theirs].filter((one) => /^[mt]/.test(one)))
			expect(merged).toContain(line);
	}
});

test("an edit leaves every byte it did not touch, line ends and blocks included", () => {
	expect(retype("a\r\nb  \r\nc", "a\nbb  \nc")).toBe("a\r\nbb  \r\nc");
	expect(retype("a\r\nb", "a\nb\nnew")).toBe("a\r\nb\r\nnew");
	expect(retype("plain\ttext ", "plain\ttexts ")).toBe("plain\ttexts ");
	const body =
		"Intro\n- [ ] milk\r\n- [x] tea\n```checklist\n- [ ] not mine\n```\nEnd\n";
	const blocks = blocksOf(body);
	expect(blocks.map(({ kind, from, to }) => [kind, from, to])).toEqual([
		["text", 0, 1],
		["check", 1, 2],
		["check", 2, 3],
		["text", 3, 8],
	]);
	// A card can stand under one paragraph: the text around it is split there and stays the same.
	expect(
		blocksOf("a\nb\nc", new Set([1])).map(({ from, to }) => [from, to]),
	).toEqual([
		[0, 2],
		[2, 3],
	]);
});

test("the caret keeps its place among the words while others change around it", () => {
	// `|` is the caret, in the old text and in the new one.
	for (const [from, to] of [
		["One\nTw|o", "Zero\nOne\nTw|o\nThree"],
		["One\n|Two", "One\nand a half\n|Two"],
		["One\nTwo|", "One, more\nTwo|"],
		["One two| three", "One, two| three"],
		["Gone\nSta|y", "Sta|y"],
		["Keep\nGo|ne", "Keep|"],
		["|", "New|"],
	] as const) {
		const at = moveCaret(
			from.replace("|", ""),
			to.replace("|", ""),
			from.indexOf("|"),
		);
		expect([to, at]).toEqual([to, to.indexOf("|")]);
	}
});

test("a closing that was not heard is said again, unless the note is open again or the connection is gone", async () => {
	const { id } = server.put({ body: "One", knight: "scribe" });
	const book = open();
	const said = () =>
		server.calls.filter((call) => call.path.endsWith("/look"));
	const say = (word: boolean, page = "page-1") =>
		tell(book.server, id, { open: word, page, version: 1 });
	const connect = (page: string) =>
		store.dispatch({
			type: "ready",
			protocol: APP_PROTOCOL_VERSION,
			page,
			principal: "owner",
			name: "owner",
			uploads: { perMessage: 3, maxBytes: 1000 },
		});
	/** Longer than the wait before it is said again. */
	const again = () => Bun.sleep(1300);
	connect("page-1");

	server.refuse = { ask: "look", status: 503 };
	say(false);
	await until(() => said().length === 1, "said");
	// Opened again before the next try, which would close what the person reads.
	say(true);
	await until(() => said().length === 2, "opened");
	await again();
	expect(said().map(({ body }) => body.open)).toEqual([false, true]);

	// What the server refuses it has heard.
	server.refuse = { ask: "look", status: 404 };
	say(false);
	await again();
	expect(said()).toHaveLength(3);

	server.refuse = { ask: "look", status: 503 };
	say(false);
	await until(() => said().length === 4, "said once more");
	connect("page-2");
	await again();
	expect(said()).toHaveLength(4);
}, 10_000);

test("a knight leaves at once, whatever becomes of the words that wait", async () => {
	const { id } = server.put({ body: "First", knight: "scribe" });
	const book = open();
	await book.refresh([id]);
	const answer = server.answer;
	// The words are refused, and so stay on the device.
	server.answer = async (path, query, init) =>
		init?.method === "PATCH"
			? Response.json({ error: "Too long." }, { status: 413 })
			: answer(path, query, init);
	book.edit(id, { body: "First, refused" });
	await until(() => book.paper(id)?.state === "unsent", "refused");
	await book.sendAway(id);
	expect(stored(id)?.knight).toBeNull();
	expect(book.paper(id)).toMatchObject({
		body: "First, refused",
		knight: null,
	});

	// A save hangs on a bad line; its answer still names the knight and comes last.
	server.answer = answer;
	server.beside(id, { knight: "scribe" });
	await book.refresh([id]);
	await saved(book, id);
	const line = Promise.withResolvers<void>();
	server.answer = async (path, query, init) => {
		const response = await answer(path, query, init);
		if (init?.method === "PATCH") await line.promise;
		return response;
	};
	book.edit(id, { body: "First, slowly" });
	await until(() => stored(id)?.body === "First, slowly", "on its way");
	await book.sendAway(id);
	expect(stored(id)?.knight).toBeNull();
	line.resolve();
	await saved(book, id);
	expect(book.paper(id)).toMatchObject({ body: "First, slowly", knight: null });
});
