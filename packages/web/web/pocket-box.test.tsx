// Two pages share a device, but neither the words on screen nor the memory of the login.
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
import { forgetNotes } from "./lib/pocket-device.ts";
import { mayLeave } from "./lib/pocket-leave.ts";
import { PocketContext } from "./lib/pocket-live.ts";
import {
	deviceStorage,
	type PocketServer,
	pocketServer,
} from "./pocket-fixture.ts";
import { type SteadyFixture, steadyFixture } from "./steady-fixture.tsx";

let f: SteadyFixture;
let server: PocketServer;
let device: Storage;
let fetcher: { mockRestore(): void };
const books: PocketBook[] = [];

beforeAll(async () => {
	f = await steadyFixture();
});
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
afterEach(async () => {
	for (const book of books.splice(0)) book.close();
	await f.reset();
	fetcher.mockRestore();
	localStorage.clear();
});
afterAll(() => f.close());

// Edits rest until the test sends them: the order in which the pages write matters.
const open = () => {
	const book = new PocketBook({
		owner: "owner",
		storage: device,
		quiet: 60_000,
		retry: 60_000,
	});
	books.push(book);
	return book;
};
const idle = async (book: PocketBook) => {
	const end = Date.now() + 1500;
	while (
		book.sending ||
		book.listing() === "loading" ||
		book.listing({ archived: true }) === "loading"
	) {
		if (Date.now() > end) throw new Error("The book did not settle");
		await Bun.sleep(2);
	}
};
const bodies = () => [...server.notes.values()].map(({ body }) => body);

for (const how of ["logs out", "goes out of view", "presses Keep"] as const) {
	test(`a thought already made a note is not kept twice when the second page ${how}`, async () => {
		const first = open();
		first.jot.text = "Meet by the mill";
		first.jot.leave();
		const second = open();
		expect(second.jot.text).toBe("Meet by the mill");
		noteJot(first);
		await idle(first);
		// The second page has been in view all along.
		if (how === "logs out") expect(await mayLeave(second)).toBe(true);
		else if (how === "goes out of view") second.jot.leave();
		else noteJot(second);
		await idle(second);
		expect(bodies()).toEqual(["Meet by the mill"]);
		expect(open().jot.text).toBe("");
		expect(second.jot.text).toBe("");
	});
}

test("a second page that wrote on still has its words when the first used the thought", async () => {
	const first = open();
	first.jot.text = "Meet by the mill";
	first.jot.leave();
	const second = open();
	second.jot.text += " at noon";
	noteJot(first);
	await idle(first);
	second.jot.leave();
	expect(open().jot.text).toBe("Meet by the mill at noon");
	expect(await mayLeave(second)).toBe(true);
	expect(bodies()).toEqual(["Meet by the mill", "Meet by the mill at noon"]);
});

for (const left of [true, false]) {
	test(`a logout elsewhere stops a page from keeping private words ${left ? "again" : "for the first time"}, not from showing them`, async () => {
		// A separate instance has the other tab's count of ended logins.
		const path = "./lib/pocket-device.ts?other-tab";
		const other: typeof import("./lib/pocket-device.ts") = await import(path);
		expect(other.forgetNotes).not.toBe(forgetNotes);
		device = localStorage;
		await f.ready("owner");
		const old = open();
		old.jot.text = "Private thought";
		if (left) old.jot.leave();
		const { id } = server.put({ body: "A note" });
		await old.load();
		old.edit(id, { body: "Private edit" });
		other.forgetNotes(undefined, device);
		old.jot.back();
		old.jot.leave();
		old.edit(id, { body: "Private edit, continued" });
		expect(JSON.stringify({ ...device })).not.toContain("Private");
		expect(old.jot.text).toBe("Private thought");
		expect(old.paper(id)?.body).toBe("Private edit, continued");

		await f.ready("owner");
		const next = open();
		expect(next.jot.text).toBe("");
		next.jot.text = "New login";
		next.jot.leave();
		old.jot.leave();
		expect(open().jot.text).toBe("New login");
		expect(JSON.stringify({ ...device })).not.toContain("Private");
	});
}

test("the box warns when the device has no room, until it keeps the words", async () => {
	const { PocketWall } = await import("./components/pocket-wall.tsx");
	device = deviceStorage(10);
	const book = open();
	await f.page.render(
		<PocketContext.Provider value={book}>
			<PocketWall />
		</PocketContext.Provider>,
	);
	const box = ".pocket-quick textarea";
	const warning = "Not sent, and lost if you close the page";
	await f.type(box, "Bring the old map");
	await f.page.act(() => book.jot.leave());
	expect(((await f.shown(box)) as HTMLTextAreaElement).value).toBe(
		"Bring the old map",
	);
	expect(f.find(".pocket-quick")?.textContent).toContain(warning);
	await f.type(box, "Map");
	await f.page.act(() => book.jot.leave());
	expect(open().jot.text).toBe("Map");
	expect(f.find(".pocket-quick")?.textContent).not.toContain(warning);
});

test("a reconnect reads both known walls, but no search", async () => {
	const book = open();
	const archive = { archived: true };
	await book.load();
	await book.load(archive);
	await book.load({ q: "map" });
	expect(book.more(archive)).toBe(false);
	server.put({ body: "New" });
	server.put({ body: "Filed", archivedAt: "2026-10-12T02:00:00.000Z" });
	server.calls.length = 0;
	book.again();
	await idle(book);
	expect(book.papers().map(({ body }) => body)).toEqual(["New"]);
	expect(book.papers(archive).map(({ body }) => body)).toEqual(["Filed"]);
	expect(server.calls).toHaveLength(2);
});

/** Two pages left different words on the same line. Neither has sent them. */
async function clash() {
	const { id } = server.put({ body: "Meet at noon" });
	const [a, b] = [open(), open()];
	await Promise.all([a.load(), b.load()]);
	a.edit(id, { body: "Meet at one" });
	b.edit(id, { body: "Meet at two" });
	a.close();
	b.close();
	const first = open();
	const second = open();
	for (const book of [first, second])
		expect(book.paper(id)).toMatchObject({ state: "clash", here: true });
	return { id, first, second };
}

for (const choice of ["mine", "theirs", "both"] as const) {
	test(`a page that saw a clash does not leave it for the next page after another chose ${choice}`, async () => {
		const { id, first, second } = await clash();
		// Sometimes both have already read the wall when the choice is made.
		if (choice !== "theirs") {
			await first.load();
			await second.load();
		}
		first.choose(id, choice);
		await idle(first);
		await second.refresh([id]);
		await idle(second);
		const next = open();
		await next.load();
		const body = choice === "mine" ? "Meet at one" : "Meet at two";
		expect(next.paper(id)).toMatchObject({ state: "saved", body });
		expect(next.unsent()).toBe(0);
		expect(bodies()).toEqual(
			choice === "both" ? [body, "Meet at one"] : [body],
		);
	});
}

test("reading the wall first does not let the onlooker outlive the choice in the other page", async () => {
	const { id, first, second } = await clash();
	await second.load();
	first.choose(id, "mine");
	await idle(first);
	await second.refresh([id]);
	await idle(second);
	const next = open();
	await next.load();
	expect(next.paper(id)).toMatchObject({ body: "Meet at one", state: "saved" });
	expect(next.unsent()).toBe(0);
});

test("a page still showing the choice does not undo a choice of the server's words", async () => {
	const { id } = server.put({ body: "Meet at noon" });
	const first = open();
	await first.load();
	first.edit(id, { body: "Meet at one" });
	server.change(id, { body: "Meet at two" });
	await first.refresh([id]);
	const second = open();
	expect(second.paper(id)?.state).toBe("clash");
	first.choose(id, "theirs");
	await idle(first);
	await second.refresh([id]);
	await idle(second);
	const next = open();
	await next.load();
	expect(next.paper(id)).toMatchObject({ body: "Meet at two", state: "saved" });
	expect(next.unsent()).toBe(0);
});

test("a page that wrote on after a choice keeps those new words too", async () => {
	const { id, first, second } = await clash();
	first.choose(id, "theirs");
	await idle(first);
	second.edit(id, { body: "Meet at one sharp" });
	await second.refresh([id]);
	const next = open();
	await next.load();
	expect(next.paper(id)).toMatchObject({
		body: "Meet at one sharp",
		theirs: { body: "Meet at two" },
	});
});

for (const how of ["a list", "a save"] as const) {
	test(`an earlier copy sent by a second page is no rival to the rest of the typing when it comes back in ${how}`, async () => {
		const { id } = server.put({ body: "Tea" });
		const first = open();
		await first.load();
		first.edit(id, { body: "Tea and milk" });
		const second = open();
		first.edit(id, { body: "Tea and milk and" });
		first.edit(id, { body: "Tea and milk and bread" });
		second.wake();
		await idle(second);
		expect(bodies()).toEqual(["Tea and milk"]);
		if (how === "a list") await first.refresh([id]);
		first.flush(id);
		await idle(first);
		expect(first.paper(id)).toMatchObject({
			body: "Tea and milk and bread",
			state: "saved",
		});
		expect(bodies()).toEqual(["Tea and milk and bread"]);
		expect(open().unsent()).toBe(0);
	});
}

test("successive copies from the middle of an edit still belong to this page", async () => {
	const { id } = server.put({ title: "Trip", body: "Tea and bread" });
	const book = open();
	await book.load();
	const first = { title: "North", body: "Tea, milk and bread" };
	const second = { title: "North", body: "Tea, coffee and bread" };
	const last = { title: "South", body: "Tea and cake" };
	book.edit(id, first);
	book.edit(id, second);
	book.edit(id, last);
	for (const words of [first, second]) {
		server.change(id, words);
		await book.refresh([id]);
		expect(book.paper(id)).toMatchObject({ ...last, state: "saving" });
	}
	book.flush(id);
	await idle(book);
	expect(server.notes.get(id)).toMatchObject(last);
});

test("words another page changed on the same line are still a choice", async () => {
	const { id } = server.put({ body: "Tea" });
	const first = open();
	await first.load();
	first.edit(id, { body: "Tea and milk" });
	const second = open();
	first.edit(id, { body: "Tea and milk and bread" });
	second.edit(id, { body: "Tea and milk and honey" });
	second.flush(id);
	await idle(second);
	await first.refresh([id]);
	expect(first.paper(id)).toMatchObject({
		state: "clash",
		body: "Tea and milk and bread",
		theirs: { body: "Tea and milk and honey" },
	});
});
