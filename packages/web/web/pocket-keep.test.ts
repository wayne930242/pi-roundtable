// What the owner wrote is never lost or overwritten without a word: two pages of one device, a box
// that was not made a note of, a note the server will not take, and the next person on the device.
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ConfigView, PocketNote } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { noteJot } from "./lib/pocket-actions.ts";
import { PocketBook } from "./lib/pocket-book.ts";
import { mayLeave } from "./lib/pocket-leave.ts";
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
let books: PocketBook[] = [];
let restore = () => {};
const posted: string[] = [];
let submit: { mockRestore(): void };

beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/pocket-leave.tsx"),
	]);
	submit = spyOn(HTMLFormElement.prototype, "submit").mockImplementation(
		function (this: HTMLFormElement) {
			posted.push(this.getAttribute("action") ?? "");
		},
	);
});
beforeEach(() => {
	server = pocketServer();
	device = deviceStorage();
	posted.length = 0;
});
afterEach(async () => {
	for (const book of books) book.close();
	books = [];
	restore();
	restore = () => {};
	await f.reset();
	localStorage.clear();
});
afterAll(async () => {
	submit.mockRestore();
	await f.close();
});

const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 3000;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await f.page.act(() => Bun.sleep(3));
	}
};

// ── Books: one is a page of the device ──

/** How many requests set out, arrived or not. */
let asked = 0;
const online = () => {
	asked = 0;
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		asked += 1;
		const url = new URL(String(input), "http://localhost/");
		return (
			(await server.answer(url.pathname.slice(1), url.searchParams, init)) ??
			Response.json({}, { status: 404 })
		);
	}) as typeof fetch);
	restore = () => fetcher.mockRestore();
};
const open = (retry = 15) => {
	const book = new PocketBook({
		owner: "owner",
		storage: device,
		quiet: 5,
		retry,
	});
	books.push(book);
	return book;
};
const state = (book: PocketBook, id: string) => book.paper(id)?.state;
const saved = (...pages: PocketBook[]) =>
	until(
		() =>
			pages.every((book) =>
				book.papers().every((paper) => paper.state === "saved"),
			),
		"saved",
	);
/** Where the device keeps words. The list of the thoughts that are notes now has ids alone. */
const keys = () =>
	Array.from({ length: device.length }, (_, at) => device.key(at) ?? "").filter(
		(key) =>
			key !== "rt-pocket:owner:jot-used" ||
			!/^\["[0-9a-f-]{36}"(,"[0-9a-f-]{36}")*\]$/.test(
				device.getItem(key) ?? "",
			),
	);
const bodies = () => [...server.notes.values()].map((note) => note.body);

/** Two pages with one note of the server open, and then no connection. */
const twoPages = async (body: string) => {
	online();
	const { id } = server.put({ body });
	const [a, b] = [open(), open()];
	await Promise.all([a.load(), b.load()]);
	server.down = true;
	return { id, a, b };
};
const write = async (book: PocketBook, id: string, body: string) => {
	book.edit(id, { body });
	await until(() => state(book, id) === "unsent", "it waits");
};

test("two pages that wrote in different places of a note out of reach leave all of it to the next page", async () => {
	const { id, a, b } = await twoPages("One\nTwo\nThree");
	await write(a, id, "One, packed\nTwo\nThree");
	await write(b, id, "One\nTwo\nThree, seen");
	await write(a, id, "One, packed up\nTwo\nThree");
	// It is one note that waits, however many copies there are of it.
	expect([a.unsent(), b.unsent()]).toEqual([1, 1]);
	a.close();
	b.close();

	const next = open();
	const all = "One, packed up\nTwo\nThree, seen";
	expect(next.paper(id)).toMatchObject({ body: all, state: "unsent" });
	expect(next.unsent()).toBe(1);
	server.down = false;
	next.wake();
	await saved(next);
	expect(bodies()).toEqual([all]);
	expect(next.unsent()).toBe(0);
	expect(keys()).toEqual([]);
});

for (const choice of ["mine", "theirs", "both"] as const) {
	test(`two pages that wrote on the same words out of reach leave both texts until the person chooses ${choice}`, async () => {
		const { id, a, b } = await twoPages("Meet at noon\nBring tea");
		await write(a, id, "Meet at one\nBring tea");
		await write(b, id, "Meet at two\nBring tea");
		a.close();
		b.close();

		const first = "Meet at one\nBring tea";
		const second = "Meet at two\nBring tea";
		const clash = {
			state: "clash",
			body: first,
			theirs: { body: second },
			here: true,
		} as const;
		let next = open();
		expect(next.paper(id)).toMatchObject(clash);
		expect(next.unsent()).toBe(1);
		next.close();
		// Still both, once it was tried to send them, and with the server back.
		next = open();
		next.wake();
		next.close();
		server.down = false;
		next = open();
		expect(next.paper(id)).toMatchObject(clash);
		next.wake();
		await next.load();
		expect(next.paper(id)).toMatchObject(clash);
		expect(bodies()).toEqual(["Meet at noon\nBring tea"]);

		next.choose(id, choice);
		await saved(next);
		expect(bodies()).toEqual(
			choice === "mine"
				? [first]
				: choice === "theirs"
					? [second]
					: [second, first],
		);
		expect(keys()).toEqual([]);
	});
}

test("a page that saves its words leaves the copy of another page, whose words come after", async () => {
	const { id, a, b } = await twoPages("One\nTwo");
	await write(a, id, "One, packed\nTwo");
	a.close();
	b.edit(id, { body: "One\nTwo, seen" });
	server.down = false;
	b.wake();
	await until(() => bodies()[0] === "One\nTwo, seen", "saved");
	expect(b.unsent()).toBe(1);
	b.close();
	const next = open();
	next.wake();
	await saved(next);
	expect(bodies()).toEqual(["One, packed\nTwo, seen"]);
	expect(keys()).toEqual([]);
});

test("a page does not write where it once wrote when another page has its words there", async () => {
	const { id, a, b } = await twoPages("One\nTwo\nThree\nFour");
	await write(a, id, "One, a\nTwo\nThree\nFour");
	await write(b, id, "One\nTwo, b\nThree\nFour");
	// It has the words of both, and the first page has gone on since.
	const c = open();
	await write(a, id, "One, a again\nTwo\nThree\nFour");
	await write(c, id, "One, a\nTwo, b\nThree, c\nFour");
	await write(b, id, "One\nTwo, b\nThree\nFour, b");
	for (const page of [a, b, c]) page.close();
	const next = open();
	const all = JSON.stringify(
		[next.paper(id)?.body, next.paper(id)?.theirs?.body].sort(),
	);
	for (const words of ["One, a again", "Two, b", "Three, c", "Four, b"])
		expect(all).toContain(words);
});

test("a new note two pages wrote on before the server had it is one note with both their words", async () => {
	online();
	server.down = true;
	const a = open();
	const id = a.add("Milk\nBread");
	await until(() => state(a, id) === "unsent", "it waits");
	const b = open();
	await write(a, id, "Milk, two\nBread");
	await write(b, id, "Milk\nBread, dark");
	a.close();
	b.close();
	server.down = false;
	const next = open();
	next.wake();
	await saved(next);
	expect([...server.notes.keys()]).toEqual([id]);
	expect(bodies()).toEqual(["Milk, two\nBread, dark"]);
	expect(keys()).toEqual([]);
});

test("a page that only looked at a waiting note is no second text", async () => {
	online();
	server.down = true;
	const a = open();
	const id = a.add("Milk");
	await until(() => state(a, id) === "unsent", "it waits");
	const b = open();
	b.wake();
	await write(a, id, "Milk and bread");
	a.close();
	b.close();
	expect(open().paper(id)).toMatchObject({
		body: "Milk and bread",
		state: "unsent",
	});
});

test("one page alone keeps its copy where it always was, and reads one that was written before", async () => {
	online();
	const base: PocketNote = server.put({ body: "One" });
	const { id } = base;
	server.down = true;
	const words = { title: "", body: "One two", color: "vellum", pinned: false };
	device.setItem(
		`rt-pocket:owner:${id}`,
		JSON.stringify({
			id,
			at: "2026-10-12T01:00:00.000Z",
			words,
			archived: false,
			base,
			sent: { ...words, body: "One tw" },
		}),
	);
	const book = open();
	expect(book.paper(id)).toMatchObject({ body: "One two", state: "unsent" });
	await write(book, id, "One two three");
	expect(keys()).toEqual([`rt-pocket:owner:${id}`]);
	const copy = JSON.parse(device.getItem(`rt-pocket:owner:${id}`) ?? "");
	expect(Object.keys(copy).sort()).toEqual([
		"archived",
		"at",
		"base",
		"id",
		"sent",
		"words",
	]);
	server.down = false;
	book.wake();
	await saved(book);
	expect(bodies()).toEqual(["One two three"]);
	expect(keys()).toEqual([]);
});

test("words taken back before they were sent leave nothing that waits", async () => {
	online();
	const { id } = server.put({ body: "One" });
	const book = open();
	await book.load();
	book.edit(id, { body: "One t" });
	book.edit(id, { body: "One" });
	expect(book.unsent()).toBe(0);
	expect(keys()).toEqual([]);
});

test("whatever three pages write, in reach or not, every word of it is on the server in the end", async () => {
	online();
	let seed = 11;
	const random = (below: number) => {
		seed = (seed * 48_271) % 2_147_483_647;
		return seed % below;
	};
	for (let round = 0; round < 20; round += 1) {
		server = pocketServer();
		device = deviceStorage();
		const { id } = server.put({ body: "one\ntwo\nthree" });
		let pages = [open(), open(), open()];
		await Promise.all(pages.map((page) => page.load()));
		const marks: string[] = [];
		for (let step = 0; step < 14; step += 1) {
			server.down = random(3) > 0;
			// The server can also take the words and its answer never arrive.
			server.lose = random(3) ? 0 : 1;
			const at = random(pages.length);
			const page = pages[at] as PocketBook;
			const body = page.paper(id)?.body;
			if (body === undefined) {
				await page.load();
				continue;
			}
			const lines = body.split("\n");
			const mark = `<${round}.${step}>`;
			marks.push(mark);
			// A word is only ever added, so each one must still be somewhere.
			if (random(4)) lines[random(lines.length)] += mark;
			else lines.splice(random(lines.length + 1), 0, mark);
			page.edit(id, { body: lines.join("\n") });
			if (random(2)) await Bun.sleep(random(12));
			if (random(4) === 0) {
				page.close();
				pages[at] = open();
				pages[at]?.wake();
			}
		}
		for (const page of pages) page.close();
		await Bun.sleep(5);
		server.down = false;
		server.lose = 0;
		for (;;) {
			const last = open();
			last.wake();
			await until(
				() =>
					last
						.papers()
						.every((one) => one.state === "saved" || one.state === "clash"),
				"settled",
			);
			const twice = last.papers().filter((one) => one.state === "clash");
			for (const { id } of twice) last.choose(id, "both");
			await until(() => !last.sending, "sent");
			last.close();
			if (!twice.length) break;
		}
		const all = bodies().join("\n");
		expect(marks.filter((mark) => !all.includes(mark))).toEqual([]);
		expect(keys()).toEqual([]);
		pages = [];
	}
}, 30_000);

// ── A note that is not taken ──

test("a note that is too long, or waits for a choice, holds back none of the later ones after a reload", async () => {
	const { id, a } = await twoPages("Meet at noon");
	const long = a.add("\u9577".repeat(23_000));
	await Bun.sleep(3);
	await write(a, id, "Meet at one");
	await Bun.sleep(3);
	const short = a.add("Short");
	a.close();
	server.change(id, { body: "Meet at two" });
	server.down = false;

	const next = open();
	next.wake();
	await until(() => state(next, short) === "saved", "the later note is sent");
	expect(state(next, long)).toBe("refused");
	expect(state(next, id)).toBe("clash");
	next.close();
	// And again with the choice still open.
	const later = open();
	const last = later.add("Last");
	later.wake();
	await until(() => state(later, last) === "saved", "the last note is sent");
});

test("a note the server refuses is not asked about again and again, and is sent once it reads otherwise", async () => {
	online();
	const { answer } = server;
	server.down = true;
	const first = open();
	const bad = first.add("Refused");
	await Bun.sleep(3);
	const good = first.add("Taken");
	await until(() => state(first, good) === "unsent", "they wait");
	first.close();

	server.down = false;
	let refusals = 0;
	server.answer = async (path, query, init) => {
		if (!String(init?.body).includes("Refused"))
			return answer(path, query, init);
		refusals += 1;
		return Response.json({ error: "No." }, { status: 413 });
	};
	const book = open(3);
	book.wake();
	await until(() => state(book, good) === "saved", "the later note is sent");
	for (let n = 0; n < 5; n += 1) {
		book.add(`Another ${n}`);
		await Bun.sleep(20);
	}
	expect(refusals).toBe(1);
	expect(state(book, bad)).toBe("unsent");
	book.edit(bad, { body: "Fine" });
	await saved(book);
	expect(bodies()).toContain("Fine");
});

test("out of reach the first note that waits is the only one that is tried", async () => {
	online();
	server.down = true;
	const first = open();
	const ids = ["One", "Two", "Three"].map((body) => first.add(body));
	await until(() => ids.every((id) => state(first, id) === "unsent"), "wait");
	first.close();
	const book = open(10_000);
	asked = 0;
	book.wake();
	await Bun.sleep(30);
	expect(asked).toBe(1);
});

// ── The page: its box, its logout, and the login before ──

const notebook = (app: Partial<NonNullable<ConfigView["app"]>> = {}) => ({
	...config,
	...(config.app && {
		app: { ...config.app, pocket: true as const, ...app },
	}),
});
const boot = (path = "/app/pocket", settings: ConfigView = notebook()) =>
	f.boot({
		width: 390,
		path,
		settings,
		answer: (at, query, init) =>
			at === "api/session"
				? { auth: "password", principal: { id: "owner", name: "owner" } }
				: server.answer(at, query, init),
	});
const BOX = ".pocket-quick textarea";
const box = async () => ((await f.shown(BOX)) as HTMLTextAreaElement).value;
const kept = () => JSON.stringify({ ...localStorage });
/** The browser drops the page now: what the device holds at this moment is all that is left of it. */
const dropped = async (event: () => void) => {
	await f.page.act(event);
	const left = { ...localStorage };
	await f.reset();
	localStorage.clear();
	for (const [key, value] of Object.entries(left))
		localStorage.setItem(key, String(value));
};
const pagehide = () => void window.dispatchEvent(new Event("pagehide"));
const hidden = () => {
	Object.defineProperty(document, "visibilityState", {
		value: "hidden",
		configurable: true,
	});
	document.dispatchEvent(new Event("visibilitychange"));
	Reflect.deleteProperty(document, "visibilityState");
};
const logOut = async () => {
	await f.go("settings");
	await f.page.click(
		await f.shown("form[action='auth/logout'] button", "Log out"),
	);
};

for (const [how, event] of [
	["is reloaded", pagehide],
	["is dropped by the phone in the background", hidden],
] as const) {
	test(`what stands in the box is there again after the page ${how}, and is no note`, async () => {
		await boot();
		await f.type(BOX, "Half a thought");
		await dropped(event);
		await boot();
		expect(await box()).toBe("Half a thought");
		expect(server.writes()).toEqual([]);
		expect(f.page.container.querySelector(".pocket-item")).toBeNull();

		// It is a note once the person says so, and the box is empty from then on.
		await f.page.click(await f.shown(".pocket-quick button"));
		await until(() => bodies().length === 1, "sent");
		expect(bodies()).toEqual(["Half a thought"]);
		expect(await box()).toBe("");
		await dropped(event);
		await boot();
		expect(await box()).toBe("");
		expect(kept()).not.toContain("Half a thought");
	});
}

test("what one page made a note of is gone from the box of another, and what two pages wrote is all there", async () => {
	online();
	const a = open();
	a.jot.text = "Half a thought";
	a.jot.leave();
	const b = open();
	expect(b.jot.text).toBe("Half a thought");
	expect(b.unsent()).toBe(0);
	noteJot(b);
	a.jot.back();
	expect(a.jot.text).toBe("");
	await saved(b);
	expect(keys()).toEqual([]);

	a.jot.text = "From one";
	b.jot.text = "From the other";
	a.jot.leave();
	b.jot.leave();
	b.jot.back();
	expect(b.jot.text).toBe("From the other");
	const next = open();
	expect(next.jot.text).toBe("From one\nFrom the other");
	next.jot.leave();
	expect(keys()).toEqual(["rt-pocket:owner:jot"]);
	b.jot.back();
	expect(b.jot.text).toBe("From one\nFrom the other");
});

test("a logout takes along what another page left in its box", async () => {
	online();
	const a = open();
	const b = open();
	a.jot.text = "Left in the other tab";
	a.jot.leave();
	b.jot.text = "Written here";
	expect(await mayLeave(b)).toBe(true);
	expect(bodies()).toEqual(["Written here\nLeft in the other tab"]);
	expect(keys()).toEqual([]);
});

test("words taken out of the box again do not come back", async () => {
	await boot();
	await f.type(BOX, "Not this");
	await dropped(pagehide);
	await boot();
	await f.type(BOX, "");
	await dropped(pagehide);
	await boot();
	expect(await box()).toBe("");
});

test("logging out makes a note of what stands in the box, and sends it first", async () => {
	await boot();
	await f.type(BOX, "Not yet a note");
	await logOut();
	await until(() => posted.length === 1, "logged out");
	expect(document.querySelector("dialog[open]")).toBeNull();
	expect(bodies()).toEqual(["Not yet a note"]);
	expect(kept()).not.toContain("Not yet a note");
});

test("logging out out of reach asks about what stands in the box, and staying keeps it as a note", async () => {
	await boot();
	server.down = true;
	await f.type(BOX, "Written on the train");
	await logOut();
	const question = await f.shown("dialog[open]", "has not been sent");
	expect(question.textContent).toContain("1 note");
	await f.page.click(await f.shown("dialog[open] button", "Stay"));
	expect(posted).toEqual([]);
	expect(kept()).toContain("on the train");
	await f.go("pocket");
	await f.shown(".pocket-item", "Written on the train");
	expect(await box()).toBe("");
});

test("a box with nothing but spaces is nothing to log out about", async () => {
	await boot();
	await f.type(BOX, "  \n ");
	await logOut();
	await until(() => posted.length === 1, "logged out");
	expect(server.writes()).toEqual([]);
});

test("another login does not find what stood in the box", async () => {
	await boot();
	await f.type(BOX, "Private thought");
	await dropped(pagehide);
	expect(kept()).toContain("Private thought");
	await boot();
	await f.ready("someone-else");
	expect(kept()).not.toContain("Private thought");
	expect(f.page.container.textContent).not.toContain("Private thought");
	for (const one of f.page.container.querySelectorAll("textarea"))
		expect(one.value).not.toContain("Private thought");
});

const copyOf = (owner: string, body: string) =>
	localStorage.setItem(
		`rt-pocket:${owner}:${uuid(1)}`,
		JSON.stringify({
			id: uuid(1),
			at: "2026-10-12T01:00:00.000Z",
			words: { title: "", body, color: "vellum", pinned: false },
			archived: false,
		}),
	);

for (const [shell, app] of [
	["a shell without a notebook", { pocket: undefined }],
	["the older shell", { legacyNavigation: true }],
	[
		"a member's shell",
		{ openCoordinator: undefined, taskWorkspace: undefined },
	],
] as const) {
	test(`signing in to ${shell} drops the copies of every other login before the page is told of it`, async () => {
		copyOf("someone-else", "Private words");
		copyOf("owner", "My own words");
		let told = "";
		const off = store.subscribe(() => {
			told ||= kept();
		});
		const settings = notebook();
		await boot("/app/rooms", {
			...settings,
			app: { ...settings.app, ...app } as ConfigView["app"],
		});
		off();
		expect(told).not.toBe("");
		expect(told).not.toContain("Private words");
		// The person's own wait for the notebook to be there again.
		expect(kept()).toContain("My own words");
		await f.ready("a-third");
		expect(kept()).not.toContain("My own words");
	});
}

test("the code every host loads holds nothing of the notebook but what the device keeps of it", () => {
	const read = new Set<string>();
	const follow = (file: string) => {
		if (read.has(file) || !existsSync(file)) return;
		read.add(file);
		if (!/\.tsx?$/.test(file)) return;
		const loader = file.endsWith("x") ? "tsx" : "ts";
		const code = readFileSync(file, "utf8");
		for (const { kind, path } of new Bun.Transpiler({ loader }).scanImports(
			code,
		))
			if (kind === "import-statement" && path.startsWith("."))
				follow(join(dirname(file), path));
	};
	follow(join(import.meta.dir, "main.tsx"));
	expect(read.size).toBeGreaterThan(50);
	expect(
		[...read]
			.map((file) => basename(file))
			.filter((one) => /^pocket/.test(one)),
	).toEqual(["pocket-device.ts"]);
});
