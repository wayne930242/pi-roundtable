import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { PocketNote, PocketSuggestion } from "../src/api-types.ts";
import { APP_PROTOCOL_VERSION } from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import { store } from "./lib/app-store.ts";
import { frameListeners } from "./lib/frame-taps.ts";
import { type PocketServer, pocketServer, uuid } from "./pocket-fixture.ts";
import {
	config,
	reachable,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";

// The whole way of a knight beside a note: invited, looking, suggesting, answered and sent away.

let f: SteadyFixture;
let server: PocketServer;
beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/pocket-editor.tsx"),
		import("./components/pocket-knight-sheet.tsx"),
	]);
});
afterEach(async () => {
	hidden(false);
	for (const close of shownAll('.toast [aria-label="Dismiss"]'))
		await f.page.click(close);
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

const pocketConfig = {
	...config,
	...(config.app && { app: { ...config.app, pocket: true as const } }),
};
/** The page's connection opens, under a name of its own as each one has. */
const connect = (page: string) =>
	f.page.act(() =>
		store.dispatch({
			type: "ready",
			protocol: APP_PROTOCOL_VERSION,
			page,
			principal: "owner",
			name: "owner",
			uploads: { perMessage: 3, maxBytes: 1000 },
		}),
	);
const boot = async (
	seed: Partial<PocketNote>[] = [],
	options: Parameters<SteadyFixture["boot"]>[0] = {},
) => {
	server = pocketServer(seed);
	await f.boot({
		width: 390,
		path: "/app/pocket",
		settings: pocketConfig,
		...options,
		answer: async (path, query, init) =>
			(await options.answer?.(path, query, init)) ??
			server.answer(path, query, init),
	});
	await connect("page-1");
};
/** Boots with the first note open. */
const open = async (
	fields: Partial<PocketNote>,
	options: Parameters<SteadyFixture["boot"]>[0] = {},
) => {
	await boot([fields], { path: `/app/pocket/${uuid(1)}`, ...options });
	await f.shown(".pocket-editor .pocket-paper");
};
const settle = (ms = 20) => f.page.act(() => Bun.sleep(ms));
const until = async (done: () => boolean, what: string, ms = 3000) => {
	const end = Date.now() + ms;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(`never: ${what}\n${f.page.container.textContent}`);
		await settle(10);
	}
};
const suggest = (
	at: number,
	before: string,
	after: string,
	reason = "Reads better.",
): PocketSuggestion => ({
	id: uuid(500 + at),
	at,
	before,
	after,
	reason,
});
const note = (n = 1) => server.notes.get(uuid(n));
/** The server tells the page which notes to read again. */
const tell = async (...ids: string[]) => {
	await f.page.act(() => {
		for (const listen of [...frameListeners]) listen({ type: "pocket", ids });
	});
	await settle(250);
};
const looks = () =>
	server.calls
		.filter((call) => call.path.endsWith("/look"))
		.map(({ body }) => [body.open, body.page]);
const asked = (part: string) =>
	server.writes().filter((call) => call.path.includes(part));
const shownAll = (selector: string) =>
	[...f.page.container.querySelectorAll<HTMLElement>(selector)].filter(
		reachable,
	);
const button = (scope: string, text: string) =>
	f.shown(`${scope} button`, text);
const guest = () => f.shown(".pocket-editor .pocket-guest");
const state = () => f.find(".pocket-editor .pocket-state")?.textContent;
const cards = () => shownAll(".pocket-suggestion");
/** The writing view in the order it stands: the fields, and the cards between them. */
const sheet = () =>
	shownAll(".pocket-body textarea, .pocket-body .pocket-suggestion").map(
		(one) =>
			one instanceof HTMLTextAreaElement
				? one.value
				: `<${one.querySelector("ins")?.textContent}>`,
	);
const field = (at: number) => {
	const one = shownAll(".pocket-body textarea")[at];
	if (!(one instanceof HTMLTextAreaElement)) throw new Error(`no field ${at}`);
	return one;
};
const write = (node: HTMLTextAreaElement, value: string, caret?: number) =>
	f.page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(node, value);
		node.setSelectionRange(caret ?? value.length, caret ?? value.length);
		node.dispatchEvent(new Event("input", { bubbles: true }));
	});
const stand = (node: HTMLTextAreaElement, from: number, to = from) =>
	f.page.act(() => {
		node.focus();
		node.setSelectionRange(from, to);
	});
function hidden(on: boolean) {
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		get: () => (on ? "hidden" : "visible"),
	});
}
const turn = (away: boolean) =>
	f.page.act(() => {
		hidden(away);
		document.dispatchEvent(new Event("visibilitychange"));
	});

test("a knight is invited from the note's header, reads this note only while it is open, and is sent away", async () => {
	await open({ body: "First\nSecond" });
	const door = await guest();
	expect(door.getAttribute("aria-label")).toBe(
		"Invite a knight to write along",
	);
	await settle(50);
	expect(looks()).toEqual([]);
	await f.page.click(door);
	const invitation = await f.shown("dialog[open]", "Invite a knight");
	expect(invitation.textContent).toContain(
		"Of your notes, the knight can read only this one.",
	);
	const names = [...invitation.querySelectorAll(".pocket-knights button")].map(
		(one) => one.textContent,
	);
	// The fixed entries can be asked too.
	expect(names).toEqual(["The guide", "Desk", "Blue pencil"]);
	await f.page.click(await button("dialog[open]", "Blue pencil"));
	await until(() => note()?.knight === "scribe", "invited");
	await until(() => looks().length === 1, "it looks");
	expect(looks()).toEqual([[true, "page-1"]]);
	await until(
		() => !document.querySelector("dialog[open]"),
		"the sheet closed",
	);
	const there = await guest();
	expect(there.getAttribute("aria-label")).toBe("Blue pencil is writing along");
	expect(there.querySelector(".av-host")).not.toBeNull();
	await until(
		() => state() === "Blue pencil can see this note too",
		"the header says who is there",
	);

	await f.page.click(there);
	await f.shown("dialog[open]", "Blue pencil is writing along");
	await f.page.click(await button("dialog[open]", "Keep writing together"));
	await until(
		() => !document.querySelector("dialog[open]"),
		"the sheet closed",
	);
	expect(note()?.knight).toBe("scribe");
	await f.page.click(there);
	await f.page.click(await button("dialog[open]", "Ask it to leave"));
	await until(() => note()?.knight === null, "sent away");
	await f.shown(".toast", "Blue pencil left");
	expect((await guest()).getAttribute("aria-label")).toBe(
		"Invite a knight to write along",
	);
	await until(() => state() === "All saved", "the note is alone again");
	await until(() => looks().length === 2, "the look ended");
	expect(looks().at(-1)).toEqual([false, "page-1"]);
});

test("a knight leaves at once, whatever becomes of the words that wait", async () => {
	// The words are refused, and so stay on the device.
	await open(
		{ body: "First", knight: "scribe" },
		{
			answer: async (_path, _query, init) =>
				init?.method === "PATCH"
					? Response.json({ error: "Too long." }, { status: 413 })
					: undefined,
		},
	);
	await write(field(0), "First, refused");
	await until(() => state() !== "All saved", "the words wait");
	await settle(900);
	await f.page.click(await guest());
	await f.page.click(await button("dialog[open]", "Ask it to leave"));
	await until(() => note()?.knight === null, "sent away");
	await until(
		() => !document.querySelector("dialog[open]"),
		"the sheet closed",
	);
	expect(field(0).value).toBe("First, refused");
	await f.reset();
	localStorage.clear();

	// A save hangs on a bad line; its answer still names the knight and comes last.
	await open({ body: "First", knight: "scribe" });
	let release = () => {};
	server.hold = new Promise((done) => {
		release = done;
	});
	await write(field(0), "First, slowly");
	await until(
		() => server.writes().some(({ method }) => method === "PATCH"),
		"the save is on its way",
	);
	await f.page.click(await guest());
	await f.page.click(await button("dialog[open]", "Ask it to leave"));
	await until(() => note()?.knight === null, "sent away before the save ends");
	await f.page.act(() => release());
	await until(() => state() === "All saved", "saved, and alone again");
	expect(note()?.body).toBe("First, slowly");
	expect((await guest()).getAttribute("aria-label")).toBe(
		"Invite a knight to write along",
	);
});

test("a note the server does not have is saved before the invitation", async () => {
	await boot();
	server.down = true;
	const box = (await f.shown(".pocket-quick textarea")) as HTMLTextAreaElement;
	await f.page.act(() => box.focus());
	await write(box, "On the train");
	await f.page.click(await f.shown(".pocket-quick button"));
	await f.page.click(await f.shown(".pocket-item .pocket-card"));
	await f.page.click(await guest());
	const line = await button("dialog[open]", "Desk");
	await f.page.click(line);
	// Out of reach it says so, and the note stays as it is.
	await f.shown('dialog[open] [role="alert"]', "needs a connection");
	server.down = false;
	await f.page.click(await button("dialog[open]", "Desk"));
	await until(() => server.writes().length >= 2, "both are asked");
	const [saved, invited] = server.writes();
	expect([saved?.method, invited?.method, invited?.body]).toEqual([
		"PUT",
		"PUT",
		{ agent: "desk" },
	]);
	expect(invited?.path).toBe(`${saved?.path}/knight`);
});

test("another device was first: the sheet shows who is there now", async () => {
	await open({ body: "Words" });
	await f.page.click(await guest());
	await f.shown("dialog[open]", "Invite a knight");
	server.beside(uuid(1), { knight: "desk" });
	await f.page.click(await button("dialog[open]", "Blue pencil"));
	const now = await f.shown("dialog[open]", "Desk is writing along");
	expect(now.querySelector('[role="alert"]')?.textContent).toContain("Desk");
	expect(note()?.knight).toBe("desk");
	expect((await guest()).getAttribute("aria-label")).toBe(
		"Desk is writing along",
	);
});

test("the knight looks when the note opens and when the typing has rested on a saved text", async () => {
	await open({ body: "One", knight: "scribe" });
	await until(() => looks().length === 1, "the note opened");
	const { promise, resolve } = Promise.withResolvers<void>();
	server.hold = promise;
	await write(field(0), "One two");
	expect(state()).toBe("Waiting for you to pause");
	await settle(700);
	await write(field(0), "One two three");
	await settle(1400);
	// The words have not landed: there is nothing new to read yet.
	expect(looks()).toHaveLength(1);
	server.hold = undefined;
	await f.page.act(() => resolve());
	await until(() => looks().length === 2, "it looks again");
	expect(note()?.body).toBe("One two three");
	expect(server.calls.at(-1)?.body.version).toBe(note()?.version);

	await write(field(0), "One two three four");
	const typed = Date.now();
	await until(() => looks().length === 3, "and again");
	expect(Date.now() - typed).toBeGreaterThan(1100);
	// A colour is no text to read.
	await f.page.click(await f.shown('.pocket-editor [aria-label="Rose paper"]'));
	await until(() => note()?.color === "rose", "coloured");
	await settle(1400);
	expect(looks()).toHaveLength(3);
});

test("a look that fails is silent, and each connection tells of the open note anew", async () => {
	await open({ body: "One", knight: "scribe" });
	await until(() => looks().length === 1, "the note opened");
	await f.page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
	await settle(50);
	// The page's old connection is gone, and what it had open with it.
	expect(looks()).toHaveLength(1);
	server.refuse = { ask: "look", status: 500 };
	await connect("page-2");
	await until(() => looks().length === 2, "the new connection looks");
	await settle(100);
	expect(f.find(".toast")).toBeNull();
	expect(state()).toBe("Blue pencil can see this note too");
	expect(looks()).toHaveLength(2);
	await write(field(0), "One two");
	await until(() => looks().length === 3, "the next occasion");
	expect(looks()).toEqual([
		[true, "page-1"],
		[true, "page-2"],
		[true, "page-2"],
	]);
});

test("nobody looks at a note that is out of sight", async () => {
	await open({ body: "One", knight: "scribe" });
	await until(() => looks().length === 1, "the note opened");
	// A glance at another tab does not end it, a longer one does.
	await turn(true);
	await settle(300);
	await turn(false);
	await settle(50);
	expect(looks()).toHaveLength(1);
	await turn(true);
	await until(() => looks().length === 2, "the tab is hidden");
	expect(looks().at(-1)).toEqual([false, "page-1"]);
	await turn(false);
	await until(() => looks().length === 3, "the tab is back");
	expect(looks().at(-1)).toEqual([true, "page-1"]);

	// Another page covers the note, which stays mounted.
	await f.go("tasks");
	await until(() => looks().length === 4, "the note is covered");
	expect(looks().at(-1)).toEqual([false, "page-1"]);
	server.change(uuid(1), { body: "Changed elsewhere" });
	await tell(uuid(1));
	await connect("page-2");
	await settle(1400);
	expect(looks()).toHaveLength(4);
	await f.go("pocket", uuid(1));
	await until(() => looks().length === 5, "the note is back");
	expect(looks().at(-1)).toEqual([true, "page-2"]);
	await f.page.act(() => void window.dispatchEvent(new Event("pagehide")));
	await until(() => looks().length === 6, "the page goes");
	expect(looks().at(-1)).toEqual([false, "page-2"]);
});

test("a quiet word in the header says that the knight is thinking", async () => {
	await open({ body: "One", knight: "scribe" });
	await f.shown(".pocket-body textarea");
	server.beside(uuid(1), { looking: true });
	await tell(uuid(1));
	expect(state()).toBe("Blue pencil is thinking");
	expect(
		f.find(".pocket-editor .pocket-state")?.getAttribute("role"),
	).toBeNull();
	server.beside(uuid(1), { looking: false });
	await tell(uuid(1));
	const rests = () => state() === "Blue pencil can see this note too";
	await until(rests, "it goes back by itself");

	// The reading stops with the connection, and nobody is there to tell the page.
	server.beside(uuid(1), { looking: true });
	await tell(uuid(1));
	expect(rests()).toBe(false);
	await f.page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
	await until(rests, "no one thinks without a connection");
});

test("a suggestion stands under its paragraph with what goes, what comes and why", async () => {
	const body = "The lamp is out.\nLet the old captain come back.\nThe end.";
	const after = "Let the old captain come back with the key.";
	await open({
		body,
		knight: "scribe",
		suggestions: [
			suggest(1, "Let the old captain come back.", after, "He had the key."),
		],
	});
	expect(sheet()).toEqual([
		"The lamp is out.\nLet the old captain come back.",
		"< with the key>",
		"The end.",
	]);
	const [card] = cards();
	expect(card?.textContent).toContain("Blue pencil suggests");
	expect(card?.textContent).toContain("He had the key.");
	expect(card?.querySelector("del")).toBeNull();
	expect(note()?.body).toBe(body);
	expect(server.writes().filter((call) => call.method === "PATCH")).toEqual([]);
});

test("a suggestion that arrives leaves the caret, a selection and a composed word alone", async () => {
	const body = "One\nTwo\nThree";
	await open({ body, knight: "scribe" });
	const node = field(0);
	await stand(node, 10);
	const two = suggest(1, "Two", "Two and a half");
	server.beside(uuid(1), { suggestions: [two] });
	await tell(uuid(1));
	expect(sheet()).toEqual(["One\nTwo", "< and a half>", "Three"]);
	// The field being written in is the same element, now with the lines after the card.
	expect(document.activeElement).toBe(node);
	expect(node.value).toBe("Three");
	expect([node.selectionStart, node.selectionEnd]).toEqual([2, 2]);
	server.beside(uuid(1), { suggestions: [] });
	await tell(uuid(1));
	expect(sheet()).toEqual([body]);
	expect(document.activeElement).toBe(node);
	expect(node.selectionStart).toBe(10);

	await stand(node, 1, 11);
	server.beside(uuid(1), { suggestions: [two] });
	await tell(uuid(1));
	expect(sheet()).toEqual([body]);
	expect([node.selectionStart, node.selectionEnd]).toEqual([1, 11]);
	await f.page.act(() => {
		node.setSelectionRange(1, 1);
		document.dispatchEvent(new Event("selectionchange"));
	});
	await until(() => cards().length === 1, "shown once nothing is selected");
	expect(node.value).toBe("One\nTwo");
	server.beside(uuid(1), { suggestions: [] });
	await tell(uuid(1));

	await stand(node, 9);
	await f.page.act(() => {
		node.dispatchEvent(
			new CompositionEvent("compositionstart", { bubbles: true }),
		);
		node.value = "One\nTwo\nTㄋㄧhree";
		node.dispatchEvent(
			new InputEvent("input", { bubbles: true, isComposing: true }),
		);
	});
	server.beside(uuid(1), { suggestions: [two] });
	await tell(uuid(1));
	expect(cards()).toEqual([]);
	expect(node.value).toBe("One\nTwo\nTㄋㄧhree");
	await f.page.act(() => {
		node.value = "One\nTwo\nT\u4f60hree";
		node.setSelectionRange(10, 10);
		node.dispatchEvent(
			new CompositionEvent("compositionend", { bubbles: true, data: "\u4f60" }),
		);
	});
	expect(sheet()).toEqual(["One\nTwo", "< and a half>", "T\u4f60hree"]);
	expect(document.activeElement).toBe(node);
	expect(node.selectionStart).toBe(2);
	await until(() => note()?.body === "One\nTwo\nT\u4f60hree", "saved");
});

test("the caret stays on its own line among lines that read the same", async () => {
	await open({ body: "Again\nAgain\nAgain", knight: "scribe" });
	const node = field(0);
	await stand(node, 8);
	server.beside(uuid(1), { suggestions: [suggest(0, "Again", "Again, then")] });
	await tell(uuid(1));
	expect(sheet()).toEqual(["Again", "<, then>", "Again\nAgain"]);
	expect(document.activeElement).toBe(node);
	expect([node.value, node.selectionStart]).toEqual(["Again\nAgain", 2]);
});

test("while words wait to be saved a suggestion follows its paragraph, and goes when that one is edited", async () => {
	await open({
		body: "One\nTwo\nThree",
		knight: "scribe",
		suggestions: [suggest(1, "Two", "Two and a half")],
	});
	const { promise, resolve } = Promise.withResolvers<void>();
	server.hold = promise;
	await write(field(0), "Zero\nOne\nTwo", 4);
	expect(sheet()).toEqual(["Zero\nOne\nTwo", "< and a half>", "Three"]);
	await write(field(0), "Zero\nOne\nTwo!");
	expect(sheet()).toEqual(["Zero\nOne\nTwo!\nThree"]);
	expect(document.activeElement).toBe(field(0));
	server.hold = undefined;
	await f.page.act(() => resolve());
	await until(() => note()?.body === "Zero\nOne\nTwo!\nThree", "saved");
});

test("taking a suggestion saves the waiting words first, then changes the one paragraph, and undo puts it back", async () => {
	await open({
		body: "One\nTwo\nThree",
		knight: "scribe",
		suggestions: [suggest(1, "Two", "Two and a half")],
	});
	await write(field(1), "Three and more");
	const before = server.writes().length;
	await f.page.click(await button(".pocket-suggestion", "Use this"));
	await f.shown(".toast", "Suggestion used");
	const steps = server
		.writes()
		.slice(before)
		.filter((call) => !call.path.endsWith("/look"));
	expect(steps.map((call) => call.method)).toEqual(["PATCH", "POST"]);
	expect(steps[0]?.body).toEqual({
		version: 1,
		body: "One\nTwo\nThree and more",
	});
	expect(steps[1]?.body).toEqual({ version: 2 });
	expect(note()).toMatchObject({
		version: 3,
		body: "One\nTwo and a half\nThree and more",
	});
	expect(sheet()).toEqual(["One\nTwo and a half\nThree and more"]);
	// The text went on: only the taken paragraph goes back.
	await write(field(0), "Zero\nOne\nTwo and a half\nThree and more");
	await f.page.click(await button(".toast", "Undo"));
	await until(
		() => note()?.body === "Zero\nOne\nTwo\nThree and more",
		"undone",
	);
	expect(sheet()).toEqual(["Zero\nOne\nTwo\nThree and more"]);
});

test("undo leaves a paragraph that was written on since", async () => {
	await open({
		body: "One\nTwo",
		knight: "scribe",
		suggestions: [suggest(1, "Two", "Two and a half")],
	});
	await f.page.click(await button(".pocket-suggestion", "Use this"));
	await f.shown(".toast", "Suggestion used");
	await write(field(0), "One\nTwo and a half, or three");
	await f.page.click(await button(".toast", "Undo"));
	await f.shown(".toast", "was changed again");
	await until(
		() => note()?.body === "One\nTwo and a half, or three",
		"the person's words stay",
	);
});

test("a suggestion for a text that has changed is not used, and the note as it is now is shown", async () => {
	await open({
		body: "One\nTwo",
		knight: "scribe",
		suggestions: [suggest(1, "Two", "Two and a half")],
	});
	await f.shown(".pocket-suggestion");
	server.change(uuid(1), { body: "One\n2", suggestions: [] });
	await f.page.click(await button(".pocket-suggestion", "Use this"));
	const told = await f.shown(".toast", "The text has changed");
	expect(told.dataset.tone).toBe("info");
	expect(sheet()).toEqual(["One\n2"]);
	expect(note()?.version).toBe(2);
});

test("declining takes a suggestion away at once, and brings it back when the server was out of reach", async () => {
	await open({
		body: "One\nTwo",
		knight: "scribe",
		suggestions: [
			suggest(0, "One", "Number one"),
			suggest(1, "Two", "Number two"),
		],
	});
	await f.shown(".pocket-suggestion");
	const { promise, resolve } = Promise.withResolvers<void>();
	server.hold = promise;
	await f.page.click(cards()[0]?.querySelectorAll("button")[1] ?? null);
	expect(sheet()).toEqual(["One\nTwo", "<Number two>"]);
	// A page of notes read meanwhile does not bring it back.
	server.beside(uuid(1), {
		suggestions: [
			suggest(0, "One", "Number one"),
			suggest(1, "Two", "Number two"),
		],
	});
	await tell(uuid(1));
	expect(cards()).toHaveLength(1);
	server.hold = undefined;
	await f.page.act(() => resolve());
	await settle(50);
	expect(asked("/skip")).toHaveLength(1);

	server.down = true;
	await f.page.click(await button(".pocket-suggestion", "No thanks"));
	await f.shown(".toast", "needs a connection");
	expect(sheet()).toEqual(["One\nTwo", "<Number two>"]);
	await f.page.click(await button(".pocket-suggestion", "Use this"));
	await settle(50);
	expect(sheet()).toEqual(["One\nTwo", "<Number two>"]);
	// Writing goes on.
	await write(field(0), "One!\nTwo");
	await until(() => state() === "Waiting to be sent", "kept here");
});

test("a suggestion answered by the keyboard leaves the focus on its paragraph", async () => {
	await open({
		body: "One\nTwo\nThree",
		knight: "scribe",
		suggestions: [
			suggest(0, "One", "Number one"),
			suggest(2, "Three", "Number three"),
		],
	});
	const [take] = (await f.shown(".pocket-suggestion")).querySelectorAll(
		"button",
	);
	// A press of a key on a button is a click no pointer made.
	await f.page.act(() => {
		take?.focus();
		take?.dispatchEvent(
			new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }),
		);
	});
	await until(() => cards().length === 1, "taken");
	const node = field(0);
	expect(document.activeElement).toBe(node);
	expect(node.value).toBe("Number one\nTwo\nThree");
	expect(node.selectionStart).toBe("Number one".length);
});

test("the wall and the panel show who writes along and how much waits", async () => {
	const seed: Partial<PocketNote>[] = [
		{ body: "Alone" },
		{ body: "Along", knight: "scribe" },
		{
			body: "One\nTwo",
			knight: "desk",
			suggestions: [
				suggest(0, "One", "Number one"),
				suggest(1, "Two", "Number two"),
			],
		},
	];
	await boot(seed);
	const chip = async (n: number) =>
		(await f.shown(`.pocket-item[data-note="${uuid(n)}"]`)).querySelector(
			".pocket-chip",
		);
	expect(await chip(1)).toBeNull();
	expect((await chip(2))?.textContent).toBe("Writing along");
	expect((await chip(3))?.textContent).toBe("2 suggestions");
	expect((await chip(3))?.querySelector(".av-host")).not.toBeNull();
	// The wall never looks.
	expect(looks()).toEqual([]);
	await f.reset();
	localStorage.setItem("rt-pocket-panel", "1");
	await boot(seed, { width: 1440, path: "/app/" });
	await f.shown(".pocket-panel .pocket-chip", "2 suggestions");
	expect(looks()).toEqual([]);
});

test("a note that opens drawn says that suggestions wait, and shows them where it is written", async () => {
	const body = "Plan\n```cards\n- title: A\n```";
	await open({ body, knight: "scribe" });
	await f.shown(".pocket-read");
	server.beside(uuid(1), { suggestions: [suggest(0, "Plan", "The plan")] });
	await tell(uuid(1));
	await f.page.click(
		await f.shown(".pocket-editor .pocket-chip", "1 suggestion"),
	);
	expect(sheet()).toEqual(["Plan", "<The plan>", body.slice(5)]);
});

test("in zh-TW the whole exchange is worded by the catalog", async () => {
	const said = (key: string) => (ZH_TW[key] ?? "").replace("{name}", "Desk");
	await open(
		{
			body: "One",
			knight: "desk",
			suggestions: [suggest(0, "One", "Number one")],
		},
		{ settings: { ...pocketConfig, locale: "zh-TW" } },
	);
	const label = async () => (await guest()).getAttribute("aria-label");
	expect(await label()).toBe(said("{name} is writing along"));
	expect(state()).toBe(said("{name} can see this note too"));
	const card = await f.shown(".pocket-suggestion", said("{name} suggests"));
	expect(
		[...card.querySelectorAll("button")].map((one) => one.textContent),
	).toEqual([said("Use this"), said("No thanks")]);
	await f.page.click(await guest());
	await f.shown("dialog[open]", said("{name} is writing along"));
	await button("dialog[open]", said("Keep writing together"));
	await f.page.click(await button("dialog[open]", said("Ask it to leave")));
	await f.shown(".toast", said("{name} left and can no longer read this note"));
	await until(
		() => !document.querySelector("dialog[open]"),
		"the sheet closed",
	);
	expect(await label()).toBe(said("Invite a knight to write along"));
	await f.page.click(await guest());
	const sheet = await f.shown(
		"dialog[open]",
		said("Invite a knight to write along"),
	);
	expect(sheet.textContent).not.toMatch(/knight|note/i);
});
