// A page keeps words on the device for as long as it is signed in, says so while it cannot, and lets
// none go that no note was made of.
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import { noteJot } from "./lib/pocket-actions.ts";
import { PocketBook } from "./lib/pocket-book.ts";
import { PocketContext } from "./lib/pocket-live.ts";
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

let f: SteadyFixture;
let server: PocketServer;
let device: Storage;
let fetcher: { mockRestore(): void } | undefined;
/** While set, the next page of a wall waits for it, after the server has read it. */
let further: Promise<void> | undefined;
const books: PocketBook[] = [];

beforeAll(async () => {
	f = await steadyFixture();
	await import("./pages/pocket.tsx");
});
beforeEach(() => {
	server = pocketServer();
	device = deviceStorage();
	further = undefined;
});
afterEach(async () => {
	for (const book of books.splice(0)) book.close();
	fetcher?.mockRestore();
	fetcher = undefined;
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

const LOGIN = "rt-pocket-login:owner";
const BOX = ".pocket-quick textarea";
const WARNING = "Not sent, and lost if you close the page";
const kept = () => JSON.stringify({ ...localStorage });
const bodies = () => [...server.notes.values()].map(({ body }) => body);
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 2500;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await f.page.act(() => Bun.sleep(5));
	}
};

/** The page itself, with the keeper that opens its book. */
const boot = () =>
	f.boot({
		width: 390,
		path: "/app/pocket",
		settings: {
			...config,
			...(config.app && { app: { ...config.app, pocket: true } }),
		},
		answer: (path, query, init) => server.answer(path, query, init),
	});
const box = async () => ((await f.shown(BOX)) as HTMLTextAreaElement).value;
const warned = () =>
	f.find(".pocket-quick")?.textContent?.includes(WARNING) === true;
const hide = () =>
	f.page.act(() => void window.dispatchEvent(new Event("pagehide")));
const add = async (text: string) => {
	await f.type(BOX, text);
	await f.page.click(await f.shown(".pocket-quick button"));
};

/** A book alone, whose requests go to the server of the test. */
const online = () => {
	fetcher ??= spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const { pathname, searchParams } = new URL(
			String(input),
			"http://localhost/",
		);
		const answer = await server.answer(pathname.slice(1), searchParams, init);
		if (searchParams.has("cursor")) await further;
		return answer ?? Response.json({}, { status: 404 });
	}) as typeof fetch);
};
const open = (storage = device, quiet = 60_000) => {
	online();
	const book = new PocketBook({
		owner: "owner",
		storage,
		quiet,
		retry: 60_000,
	});
	books.push(book);
	return book;
};

// ── Signed in again ──

let tabs = 0;
/** Another tab of the browser: the same device, a memory of its own. */
const otherTab = async (): Promise<typeof import("./lib/pocket-device.ts")> => {
	tabs += 1;
	return import(`./lib/pocket-device.ts?mark-${tabs}`);
};

test("after a logout and a new login in another tab, what is typed from then on is kept, and nothing from before", async () => {
	const { id } = server.put({ body: "A note" });
	await boot();
	const other = await otherTab();
	await f.type(BOX, "Private thought");
	server.down = true;
	await add("Private note");
	await f.type(BOX, "Private thought");
	other.forgetNotes(undefined, localStorage);
	other.signInForNotes("owner", localStorage);
	await f.ready("owner");
	await hide();
	expect(kept()).not.toContain("Private");
	expect(await box()).toBe("Private thought");
	expect(warned()).toBe(true);
	await f.shown(".pocket-item", "Private note");

	// Words that go on from the older ones hold those, so they stay off the device with them.
	await f.type(BOX, "Private thought, continued");
	await hide();
	expect(kept()).not.toContain("Private");
	expect(warned()).toBe(true);

	await add("Private no more");
	expect(kept()).not.toContain("Private");
	await add("Brand new note");
	await f.type(BOX, "Under the new login");
	await hide();
	expect(kept()).toContain("Brand new note");
	expect(kept()).toContain("Under the new login");
	expect(warned()).toBe(false);
	expect(kept()).not.toContain("Private");
	expect(server.notes.get(id)?.body).toBe("A note");
});

test("a note from before a new login is kept on the device again once it is saved", async () => {
	await f.ready("owner");
	const book = open(localStorage);
	server.down = true;
	const id = book.add("Private note");
	await until(() => book.paper(id)?.state === "unsent", "it waits");
	expect(kept()).toContain("Private note");
	const other = await otherTab();
	other.forgetNotes(undefined, localStorage);
	other.signInForNotes("owner", localStorage);
	await f.ready("owner");
	expect(book.paper(id)).toMatchObject({ kept: false, state: "unsent" });
	book.edit(id, { body: "Private note, longer" });
	expect(kept()).not.toContain("Private");
	server.down = false;
	book.flush(id);
	await until(() => book.paper(id)?.state === "saved", "saved");
	server.down = true;
	book.edit(id, { body: "Changed since" });
	expect(book.paper(id)?.kept).toBe(true);
	expect(kept()).toContain("Changed since");
});

test("a login that began on a full device keeps words once there is room and the page is back", async () => {
	localStorage.setItem(
		`rt-pocket:owner:${uuid(700)}`,
		JSON.stringify({
			id: uuid(700),
			at: "2026-10-12T01:00:00.000Z",
			words: { title: "", body: "Waits", color: "vellum", pinned: false },
			archived: false,
		}),
	);
	const { setItem } = localStorage;
	const writeWith = (value: Storage["setItem"]) =>
		Object.defineProperty(localStorage, "setItem", {
			value,
			configurable: true,
		});
	writeWith(() => {
		throw new Error("the storage is full");
	});
	try {
		server.down = true;
		await boot();
		expect(localStorage.getItem(LOGIN)).toBeNull();
		await f.type(BOX, "No room for this");
		await hide();
		expect(warned()).toBe(true);
	} finally {
		writeWith(setItem);
	}
	await f.ready("owner");
	await f.type(BOX, "Room at last");
	await hide();
	expect(kept()).toContain("Room at last");
	expect(warned()).toBe(false);

	// The copy from before is this page's to take away as well, or the next one would ask about it.
	expect(kept()).toContain("Waits");
	server.down = false;
	await f.page.act(() => void window.dispatchEvent(new Event("online")));
	await until(() => bodies().includes("Waits"), "sent");
	await until(() => !kept().includes("Waits"), "its copy is gone");
});

for (const back of ["the page reconnects", "it reads the mark again"]) {
	test(`of two tabs that sign in at once, the one that wrote first keeps words once ${back}`, async () => {
		localStorage.removeItem(LOGIN);
		await f.ready("owner");
		const book = open(localStorage);
		// The other had read no mark either, and wrote its own over this one.
		localStorage.setItem(LOGIN, "of-the-other-tab");
		if (back === "the page reconnects") await f.ready("owner");
		else await Bun.sleep(600);
		book.jot.text = "Typed in the first tab";
		book.jot.leave();
		expect(book.jot.kept).toBe(true);
		expect(open(localStorage).jot.text).toBe("Typed in the first tab");
		expect(localStorage.getItem(LOGIN)).toBe("of-the-other-tab");
	});
}

// ── What another page did with the same words ──

/** Two pages with the same words in their boxes, left on the device by the first. */
const shared = (text: string) => {
	const a = open();
	a.jot.text = text;
	a.jot.leave();
	const b = open();
	expect(b.jot.text).toBe(text);
	return { a, b };
};

for (const did of ["made a note of others", "emptied its box"] as const) {
	for (const how of ["presses Add", "goes out of view"] as const) {
		test(`words another page replaced and ${did} stay for the page that ${how}`, async () => {
			const { a, b } = shared("Call the mill");
			if (did === "emptied its box") {
				b.jot.text = "";
				b.jot.leave();
			} else {
				b.jot.text = "Buy tea";
				noteJot(b);
				await until(() => bodies().length === 1, "the other note");
			}
			const others = did === "emptied its box" ? [] : ["Buy tea"];
			if (how === "goes out of view") {
				a.jot.leave();
				expect(a.jot.text).toBe("Call the mill");
				expect(open().jot.text).toBe("Call the mill");
			}
			noteJot(a);
			await until(() => bodies().length > others.length, "its own note");
			expect(bodies()).toEqual([...others, "Call the mill"]);
			expect(a.jot.text).toBe("");
			expect(open().jot.text).toBe("");
		});
	}
}

test("a third page with a thought that is a note already makes no second one of it", async () => {
	const { a, b } = shared("Call the mill");
	const c = open();
	noteJot(b);
	await until(() => bodies().length === 1, "sent");
	a.jot.leave();
	expect(a.jot.text).toBe("");
	noteJot(c);
	await until(() => !c.sending && c.unsent() === 0, "settled");
	expect(bodies()).toEqual(["Call the mill"]);
	expect(c.jot.text).toBe("");
});

test("the start of a thought goes from another page once the whole of it is a note", async () => {
	const a = open(device, 5);
	const rested = () => Bun.sleep(20);
	a.jot.text = "Call";
	await rested();
	const b = open();
	expect(b.jot.text).toBe("Call");
	a.jot.text = "Call the mill";
	await rested();
	a.jot.text = "Call the mill at noon";
	noteJot(a);
	await until(() => bodies().length === 1, "sent");
	b.jot.leave();
	expect(b.jot.text).toBe("");
	expect(open().jot.text).toBe("");
});

test("a thought another page took in for a logout goes with the note it became, also where the login stayed", async () => {
	const { a, b } = shared("Call the mill");
	b.jot.text = "Buy tea";
	b.jot.leave();
	a.jot.text = "Call the mill at noon";
	a.jot.leave();
	a.jot.gather();
	expect(a.jot.text).toBe("Call the mill at noon\nBuy tea");
	noteJot(a);
	await until(() => bodies().length === 1, "sent");
	b.jot.leave();
	expect(b.jot.text).toBe("");
	expect(open().jot.text).toBe("");
});

test("a page that hears late of a note leaves no thought for the next one", async () => {
	const { a, b } = shared("Call the mill");
	const c = open();
	noteJot(b);
	await until(() => bodies().length === 1, "sent");
	for (const page of [a, c]) page.jot.leave();
	expect(c.jot.text).toBe("");
	expect(open().jot.text).toBe("");
});

test("the start of a thought goes from another page however long the typing went on", async () => {
	const a = open(device, 5);
	a.jot.text = "Call";
	a.jot.leave();
	const b = open();
	for (let word = 1; word <= 40; word += 1) {
		a.jot.text += ` ${word}`;
		a.jot.leave();
	}
	noteJot(a);
	await until(() => bodies().length === 1, "sent");
	b.jot.leave();
	expect(b.jot.text).toBe("");
});

test("the same thought written a second time is a second note", async () => {
	const book = open();
	for (const count of [1, 2]) {
		book.jot.text = "Buy milk";
		book.jot.leave();
		noteJot(book);
		await until(() => bodies().length === count, "sent");
	}
	expect(bodies()).toEqual(["Buy milk", "Buy milk"]);
});

// ── A full device ──

test("the box warns of a full device while the page is open, once the typing rests", async () => {
	const { PocketWall } = await import("./components/pocket-wall.tsx");
	device = deviceStorage(60);
	const tries = spyOn(device, "setItem");
	const book = open(device, 80);
	await f.page.render(
		<PocketContext.Provider value={book}>
			<PocketWall />
		</PocketContext.Provider>,
	);
	const long = "Bring the old map of the valley, and the lamp from the shed";
	for (const end of [5, 15, 25, 35, long.length])
		await f.type(BOX, long.slice(0, end));
	expect(tries).not.toHaveBeenCalled();
	await until(warned, "warned");
	expect(tries.mock.calls.length).toBeLessThan(3);
	expect(await box()).toBe(long);
	await f.type(BOX, "Map");
	await until(() => !warned(), "there is room for less");
	expect(open().jot.text).toBe("Map");
});

// ── The wall ──

test("a reconnect while more of the wall is read reads its top after that", async () => {
	for (let at = 1; at <= 70; at += 1) server.put({ body: `Note ${at}` });
	const book = open();
	await book.load();
	let arrive = () => {};
	further = new Promise((done) => {
		arrive = done;
	});
	const more = book.load({ next: true });
	await Bun.sleep(5);
	server.put({ body: "Written elsewhere" });
	book.again();
	arrive();
	await more;
	await until(() => book.listing() === "ready", "read");
	expect(book.papers()[0]?.body).toBe("Written elsewhere");
	expect(book.papers()).toHaveLength(61);
});
