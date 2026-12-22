import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { PocketNote } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { PocketBook } from "./lib/pocket-book.ts";
import {
	deviceStorage,
	type PocketServer,
	pocketServer,
	uuid,
} from "./pocket-fixture.ts";
import {
	config,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";

// The orders of the notebook's wall: first as the book keeps them, then as the page shows them.

const KEY = "rt-pocket-order:owner";
let f: SteadyFixture;
let server: PocketServer;
let restore = () => {};
let books: PocketBook[] = [];
beforeAll(async () => {
	f = await steadyFixture();
	await import("./pages/pocket.tsx");
	await import("./components/pocket-editor.tsx");
});
afterEach(async () => {
	for (const book of books) book.close();
	books = [];
	restore();
	restore = () => {};
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

/** A book of its own over a device where this order was chosen before. */
const open = (order: string, device = deviceStorage()) => {
	if (order) device.setItem(KEY, order);
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		return (
			(await server.answer(url.pathname.slice(1), url.searchParams, init)) ??
			Response.json({}, { status: 404 })
		);
	}) as typeof fetch);
	restore = () => fetcher.mockRestore();
	const book = new PocketBook({
		owner: "owner",
		storage: device,
		quiet: 10,
		retry: 15,
	});
	books.push(book);
	return book;
};
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 2500;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await f.page.act(() => Bun.sleep(5));
	}
};
const titles = (book: PocketBook) => book.papers().map((paper) => paper.title);
const reads = () => server.calls.filter((call) => call.method === "GET");
const name = (n: number) => `T${String(n).padStart(2, "0")}`;
/** 75 notes whose titles stand in another order than the one they were written in. */
const shuffled = () =>
	Array.from({ length: 75 }, (_, n) => ({ title: name((n * 37) % 75) }));
const names = (count: number) =>
	Array.from({ length: count }, (_, n) => name(n));

test("a wall that is partly read shows no more than was read in its order, and grows at its end only", async () => {
	server = pocketServer(shuffled());
	const book = open("title");
	// Known by another way than this wall: a search, a task, the wall in another order.
	await book.refresh(Array.from({ length: 40 }, (_, n) => uuid(n + 1)));
	await book.load();
	expect(titles(book)).toEqual(names(30));
	expect(book.more()).toBe(true);
	await book.load({ next: true });
	expect(titles(book)).toEqual(names(60));
	await book.load({ next: true });
	expect(titles(book)).toEqual(names(75));
	expect(book.more()).toBe(false);
});

test("until a wall is read in its order it says that more is on its way", async () => {
	server = pocketServer(shuffled());
	const book = open("title");
	await book.refresh([uuid(1), uuid(2), uuid(3)]);
	const reading = book.load();
	expect(titles(book)).toEqual([name(0), name(37), name(74)]);
	expect(book.more()).toBe(true);
	await reading;
});

for (const order of ["title", "created", "edited"])
	test(`after a lost connection a wall by ${order} has what came between, and is no shorter`, async () => {
		server = pocketServer(shuffled());
		const book = open(order);
		await book.load();
		await book.load({ next: true });
		expect(book.papers()).toHaveLength(60);
		const shown = titles(book);
		// More than a page of them, so the first page read again does not reach what is known.
		for (let n = 0; n < 32; n += 1) server.put({ title: `T40 new ${n}` });
		server.put({ title: "T99 new" });
		let least = 60;
		const stop = book.subscribe(() => {
			least = Math.min(least, book.papers().length);
		});
		book.again();
		await until(
			() => book.listing() === "ready" && titles(book).includes("T40 new 31"),
			"it is read again",
		);
		stop();
		expect(least).toBe(60);
		const now = titles(book);
		expect(now.filter((one) => shown.includes(one))).toEqual(shown);
		expect(now.filter((one) => one.startsWith("T40 new"))).toHaveLength(32);
		while (book.more()) await book.load({ next: true });
		expect(book.papers()).toHaveLength(108);
	});

test("a note not sent yet stands at its place by title, and stays drawn once it is saved", async () => {
	server = pocketServer(shuffled());
	const book = open("title");
	await book.load();
	server.down = true;
	const early = book.add("T05 and a half");
	const late = book.add("Z, written past what was read");
	const place = (id: string) =>
		book.papers().findIndex((paper) => paper.id === id);
	const stands = () => {
		expect([place(early), place(late)]).toEqual([6, 31]);
		expect(book.papers()).toHaveLength(32);
	};
	stands();
	server.down = false;
	book.wake();
	await until(() => book.unsent() === 0, "both are saved");
	stands();
	await book.load({ next: true });
	expect(place(late)).toBe(61);
});

test("writing in a note moves it only when what it is sorted by changed", async () => {
	const seed = ["Ant", "Bee", "Cow"].map((title) => ({ title, body: "One" }));
	server = pocketServer(seed);
	const byTitle = open("title");
	await byTitle.load();
	byTitle.edit(uuid(2), { body: "Aardvark", color: "rose" });
	await until(() => byTitle.unsent() === 0, "saved");
	expect(titles(byTitle)).toEqual(["Ant", "Bee", "Cow"]);
	byTitle.edit(uuid(2), { title: "dog" });
	expect(titles(byTitle)).toEqual(["Ant", "Cow", "dog"]);
	await until(() => byTitle.unsent() === 0, "saved");
	byTitle.close();
	const byAge = open("created");
	await byAge.load();
	byAge.edit(uuid(1), { title: "Zebra" });
	await until(() => byAge.unsent() === 0, "saved");
	expect(titles(byAge)).toEqual(["Cow", "dog", "Zebra"]);
	const first = byAge.add("New");
	// Notes of one millisecond go by their ids.
	await Bun.sleep(3);
	const second = byAge.add("Newer");
	const newest = () =>
		byAge
			.papers()
			.slice(0, 2)
			.map(({ id }) => id);
	expect(newest()).toEqual([second, first]);
	await until(() => byAge.unsent() === 0, "saved");
	expect(newest()).toEqual([second, first]);
});

test("a wall that is wholly read is whole in every order, with nothing more to ask", async () => {
	server = pocketServer(shuffled());
	const book = open("");
	expect(book.order).toBe("edited");
	while (book.listing() === undefined || book.more())
		await book.load({ next: book.listing() !== undefined });
	const asked = reads().length;
	book.sort("title");
	expect(titles(book)).toEqual(names(75));
	expect([book.listing(), book.more()]).toEqual(["ready", false]);
	expect(reads()).toHaveLength(asked);
});

test("a device keeps the choice of each login, and one that keeps nothing has it until the page closes", () => {
	const device = deviceStorage();
	const book = (owner: string, storage = device) => {
		const one = new PocketBook({ owner, storage });
		books.push(one);
		return one;
	};
	book("ada").sort("title");
	expect(book("ada").order).toBe("title");
	expect(book("bob").order).toBe("edited");
	device.setItem("rt-pocket-order:bob", "newest");
	expect(book("bob").order).toBe("edited");
	const full = deviceStorage(0);
	book("cid", full).sort("created");
	expect(book("cid", full).order).toBe("created");
	expect(book("dan", full).order).toBe("edited");
});

// The page

const boot = async (
	seed: Partial<PocketNote>[],
	{ width = 1440, path = "/app/pocket" } = {},
) => {
	server = pocketServer(seed);
	/** Set, a page of notes waits for it. */
	const slow = { hold: undefined as Promise<void> | undefined };
	await f.boot({
		width,
		path,
		settings: {
			...config,
			...(config.app && { app: { ...config.app, pocket: true as const } }),
		},
		async answer(path, query, init) {
			if (path === "api/pocket") await slow.hold;
			return server.answer(path, query, init);
		},
	});
	return slow;
};
const cards = (root = ".pocket-wall") =>
	[...f.page.container.querySelectorAll<HTMLElement>(`${root} .pocket-item`)]
		.filter((one) => !one.closest("[inert]"))
		.map((one) => one.querySelector("h3")?.textContent ?? "");
/** The code that draws a menu comes after the page. */
const showMenu = async () => {
	await f.page.click(await f.shown('[aria-label="Notebook menu"]'));
	await f.shown('[role^="menuitem"]');
};
const items = () =>
	[...f.page.container.querySelectorAll('[role^="menuitem"]')].map((one) => [
		one.textContent,
		one.getAttribute("aria-checked"),
	]);
const choose = async (label: string) => {
	await showMenu();
	await f.page.click(await f.shown('[role="menuitemcheckbox"]', label));
};
const fruit = [
	{ title: "Pear" },
	{ title: "apple" },
	{ title: "Fig", pinned: true },
	{ title: "Mango" },
];

test("the menu marks the present order, and one chosen by key is drawn at once, from the top", async () => {
	const slow = await boot([...fruit, ...shuffled()]);
	await f.shown(".pocket-card", "T01");
	expect(cards()[1]).toBe(name((74 * 37) % 75));
	const { promise, resolve } = Promise.withResolvers<void>();
	slow.hold = promise;
	const scroller = await f.shown(".pocket-scroll");
	scroller.scrollTop = 400;
	await showMenu();
	const wanted = (chosen: string) => [
		["Archived notes", null],
		...["Last edited", "Last created", "Title"].map((one) => [
			one,
			String(one === chosen),
		]),
	];
	expect(items()).toEqual(wanted("Last edited"));
	const menu = await f.shown('[role="menu"]');
	await f.page.act(() => {
		menu.dispatchEvent(
			new KeyboardEvent("keydown", { key: "End", bubbles: true }),
		);
	});
	expect(document.activeElement?.textContent).toBe("Title");
	await f.page.click(document.activeElement);
	// Nothing was read in this order yet: what is known stands in it, and more is on its way.
	expect(cards()).toHaveLength(30);
	expect(cards()).toEqual(
		[...cards()].sort((a, b) =>
			a === "Fig" ? -1 : b === "Fig" ? 1 : a < b ? -1 : 1,
		),
	);
	expect(scroller.scrollTop).toBe(0);
	expect((await f.shown(".pocket-more")).textContent).toBe("Loading…");
	resolve();
	await until(() => cards()[1] === "apple", "it is read in this order");
	expect(cards()).toHaveLength(30);
	expect(cards()[4]).toBe(name(0));
	expect((await f.shown(".pocket-more")).textContent).toBe("Load more");
	await showMenu();
	expect(items()).toEqual(wanted("Title"));
});

test("a phone's sheet offers the same, and the wall, the archive, a search and the panel share the choice", async () => {
	const archivedAt = "2026-10-12T02:00:00.000000Z";
	await boot(
		[...fruit, { title: "Old", archivedAt }, { title: "New", archivedAt }],
		{ width: 390 },
	);
	await f.shown(".pocket-card", "Mango");
	expect(cards()).toEqual(["Fig", "Mango", "apple", "Pear"]);
	await choose("Title");
	const sorted = ["Fig", "apple", "Mango", "Pear"];
	await until(() => cards().join() === sorted.join(), "by title");
	await f.page.click(await f.shown('[aria-label="Search the notebook"]'));
	await f.type(".pocket-search input", "a");
	await until(() => cards().join() === "apple,Mango,Pear", "found by title");
	await f.page.click(await f.shown('[aria-label="Search the notebook"]'));
	await showMenu();
	await f.page.click(await f.shown('[role="menuitem"]', "Archived notes"));
	await until(() => cards().join() === "New,Old", "the archive by title");

	await f.reset();
	await boot(fruit, { path: "/app/" });
	await f.page.click(await f.shown('.room [aria-label="Pocket notebook"]'));
	await f.shown(".pocket-panel .pocket-card");
	expect(cards(".pocket-panel")).toEqual(sorted);
	// Another login on the device starts with its own.
	await f.page.act(() =>
		store.dispatch({
			type: "ready",
			protocol: 1,
			principal: "someone-else",
			name: "Someone else",
			uploads: { perMessage: 3, maxBytes: 1000 },
		}),
	);
	expect(localStorage.getItem("rt-pocket-order:someone-else")).toBeNull();
	expect(localStorage.getItem(KEY)).toBe("title");
});
