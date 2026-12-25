// The notes a knight worked on, in the chat: a card below the answer, to be undone and written in.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { PocketActChange, RoomMessage } from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
import { frameListeners } from "./lib/frame-taps.ts";
import { type PocketServer, pocketServer, uuid } from "./pocket-fixture.ts";
import {
	config,
	guide,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
let server: PocketServer;
let messages: RoomMessage[];
let more: boolean;
/** Answers a request for the texts of an act in the test's own way. */
let texts: (() => Promise<Response | undefined>) | undefined;
const day = new Date().toISOString().slice(0, 10);
/** A time of today, or of an earlier day. */
const at = (minute: number, on = day) =>
	`${on}T00:${String(minute).padStart(2, "0")}:00.000Z`;

/** Closes the page. The store outlives it, so another login takes the messages out of it. */
const leave = async () => {
	await f.reset();
	await f.ready("nobody");
};
beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/note-turn.tsx"),
	]);
});
afterEach(async () => {
	await leave();
	localStorage.clear();
});
afterAll(() => f.close());

const said = (
	id: number,
	kind: "owner" | "agent",
	text: string,
	on?: string,
): RoomMessage => ({
	id,
	room: guide.key,
	kind,
	...(kind === "agent" && { agent: "guide" }),
	author: kind === "agent" ? "The guide" : "owner",
	text,
	files: [],
	at: at(id, on),
});
/** What the knight does during a turn, at a minute. */
const did = (
	minute: number,
	kind: PocketActChange["kind"],
	id: string,
	fields: Parameters<PocketServer["knight"]>[2] = {},
	more: Partial<PocketActChange> = {},
	on?: string,
) =>
	Object.assign(
		server.knight(kind, id, fields, { agent: "guide", place: guide.key }),
		{ at: at(minute, on) },
		more,
	);
const boot = async ({ width = 1440, pocket = true, on = day } = {}) => {
	messages = [said(1, "owner", "Please", on), said(5, "agent", "Done.", on)];
	more = false;
	texts = undefined;
	await f.boot({
		width,
		settings: {
			...config,
			...(config.app && {
				app: { ...config.app, ...(pocket && { pocket: true as const }) },
			}),
		},
		answer: async (path, query, init) => {
			if (path === `api/rooms/${encodeURIComponent(guide.key)}/messages`)
				return { messages, more, cards: [] };
			const own = path.startsWith("api/pocket/acts/") && (await texts?.());
			return own || server.answer(path, query, init);
		},
	});
	await f.shown(".message", "Done.");
};
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 2500;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await f.page.act(() => Bun.sleep(5));
	}
};
const settled = () => f.page.act(() => Bun.sleep(60));
const tell = async (...ids: string[]) => {
	await f.page.act(() => {
		for (const listen of [...frameListeners])
			listen({ type: "pocket", ids, acts: true });
	});
	await f.page.act(() => Bun.sleep(220));
};
/** What the chat shows, in order: the messages by their ids, and the cards by what they say. */
const chat = () =>
	[
		...f.page.container.querySelectorAll<HTMLElement>(
			".messages > .message, .messages > .note-turn",
		),
	].map((row) =>
		row.dataset.notes
			? `${row.dataset.alone ? "alone" : "card"}:${row.querySelectorAll(".note-slot").length}`
			: Number(row.dataset.mid),
	);
const press = async (text: string, within = ".note-turn") =>
	f.page.click(await f.shown(`${within} button`, text));
const paper = () => f.find(".note-paper")?.textContent ?? "";
const note = (n = 1) => server.notes.get(uuid(n));
const focused = () => document.activeElement?.textContent;

// ── Its place ──

test("the card stands below the answer of its turn, and a run without one is a line with its face, cause and time", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }, { body: "Tea" }]);
	did(2, "edit", uuid(1), { body: "Two" }, { reply: 5 });
	did(
		20,
		"edit",
		uuid(2),
		{ pinned: true },
		{ reply: null, cause: "schedule", caller: "Morning" },
	);
	await boot();
	await until(() => chat().length === 4, "both");
	expect(chat()).toEqual([1, 5, "card:1", "alone:1"]);
	expect(paper()).toContain("PlanTwo");
	const alone = (await f.shown("[data-alone]")).textContent;
	expect(alone).toContain("The guide");
	expect(alone).toContain("Schedule “Morning”");
	expect(alone).toContain("00:20");
	expect(alone).toContain("Pinned “Tea”");
	expect(f.reads.some((path) => path.includes("pocket/acts?"))).toBe(true);
});

test("a card waits for the answer while the knight works, and then comes in below it", async () => {
	server = pocketServer([{ body: "One" }]);
	await boot();
	const frame = (typing: boolean) =>
		f.page.act(() =>
			store.dispatch({
				type: "activity",
				room: guide.key,
				typing,
				stoppable: false,
			}),
		);
	await frame(true);
	did(6, "edit", uuid(1), { body: "Two" });
	await tell(uuid(1));
	expect(chat()).toEqual([1, 5]);
	await f.page.act(() =>
		store.dispatch({
			type: "message",
			room: guide.key,
			message: said(8, "agent", "Changed it."),
		}),
	);
	expect(chat()).toEqual([1, 5, 8, "card:1"]);
});

test("another login, a host without the notebook and a logout show no card and ask for none", async () => {
	server = pocketServer([{ body: "Private" }]);
	did(2, "edit", uuid(1), { body: "Private too" }, { reply: 5 });
	await boot({ pocket: false });
	await settled();
	expect(chat()).toEqual([1, 5]);
	expect(f.reads.filter((path) => path.includes("pocket"))).toEqual([]);
	await leave();
	await boot();
	await until(() => chat().length === 3, "his own");
	server.down = true;
	await f.ready("someone else");
	await settled();
	expect(f.page.container.textContent).not.toContain("Private");
	expect(f.find(".note-turn")).toBeNull();
});

test("a card of an earlier day is one line, and so is an older card of the same note", async () => {
	const before = "2026-10-01";
	server = pocketServer([{ title: "Plan", body: "One" }]);
	did(2, "edit", uuid(1), { body: "Two" }, { reply: 5 }, before);
	await boot({ on: before });
	expect((await f.shown(".note-line")).textContent).toContain("Changed “Plan”");
	expect(f.find(".note-line [data-undo]")).toBeNull();
	await press("Changed");
	expect(paper()).toContain("Two");
	expect(document.activeElement?.className).toBe("note-pen");

	await leave();
	server = pocketServer([{ title: "Plan", body: "One" }]);
	did(2, "edit", uuid(1), { body: "Two" }, { reply: 5 });
	did(6, "edit", uuid(1), { body: "Three" }, { reply: null });
	await boot();
	await until(() => chat().length === 4, "both");
	expect(
		[...f.page.container.querySelectorAll(".note-slot")].map((slot) =>
			slot.querySelector(".note-paper") ? "paper" : "line",
		),
	).toEqual(["line", "paper"]);
});

/** A note that was changed on each of ten days, the last one today. */
const daily = async () => {
	server = pocketServer([{ title: "Plan", body: "Day 0" }]);
	const days = Array.from({ length: 10 }, (_, n) =>
		new Date(Date.now() - (9 - n) * 86_400_000).toISOString().slice(0, 10),
	);
	for (const [n, on] of days.entries())
		did(
			6,
			"edit",
			uuid(1),
			{ body: `Day ${n + 1}` },
			{ reply: null },
			n === 9 ? day : on,
		);
	await boot({ on: days[0] ?? day });
	await until(() => chat().length === 12, "all ten");
	await settled();
};
const textReads = () =>
	f.reads.filter((path) => path.startsWith("api/pocket/acts/"));
const oldest = async () => {
	const slot = (await f.shown(".note-turn .note-slot")) as HTMLElement;
	expect(slot.querySelector(".note-paper")).toBeNull();
	return slot;
};

test("a conversation reads no texts for the changes that are one line, and those of one when it is unfolded", async () => {
	await daily();
	expect(f.page.container.querySelectorAll(".note-paper")).toHaveLength(1);
	expect(textReads()).toEqual([]);
	const slot = await oldest();
	const gate = Promise.withResolvers<undefined>();
	texts = () => gate.promise;
	await f.page.click(slot.querySelector(".note-open"));
	await settled();
	// It opens as it stays: nothing in it changes once the texts are here.
	expect(slot.querySelector(".note-paper")).toBeNull();
	expect(textReads()).toHaveLength(1);
	await f.page.act(() => gate.resolve(undefined));
	await until(() => slot.querySelector(".note-paper") !== null, "open");
	expect(slot.querySelector(".note-after")?.textContent).toContain(
		"Changed again since",
	);
	expect(textReads()).toHaveLength(1);
});

test("a card whose texts cannot be read opens as the note is, and says so", async () => {
	await daily();
	const slot = await oldest();
	texts = async () => Response.json({ error: "Not now." }, { status: 500 });
	await f.page.click(slot.querySelector(".note-open"));
	await until(() => slot.querySelector(".note-paper") !== null, "open");
	expect(slot.querySelector(".note-paper")?.textContent).toContain("Day 10");
	expect((await f.shown(".toast")).textContent).toContain("Not now.");
});

// ── What it does ──

test("one press undoes, another takes that back, and the keyboard stays on the card", async () => {
	server = pocketServer([{ title: "Plan", body: "One\nTwo" }]);
	const act = did(2, "edit", uuid(1), { body: "One\n2" }, { reply: 5 });
	await boot();
	await press("Undo");
	await until(() => note()?.body === "One\nTwo", "undone");
	expect(act.settled).toBe("undone");
	expect((await f.shown(".note-line")).textContent).toContain(
		"Put back “Plan”",
	);
	expect(focused()).toBe("Undo the undo");
	await press("Undo the undo");
	await until(() => note()?.body === "One\n2", "there again");
	expect(act.settled).toBe("kept");
	expect(focused()).toBe("Undo");
	await press("Fold");
	expect(f.find(".note-paper")).toBeNull();
});

test("an undo the server did not hear of takes nothing away, and its button is there to press again", async () => {
	server = pocketServer([{ body: "One\nTwo" }]);
	const act = did(2, "edit", uuid(1), { body: "One\n2" }, { reply: 5 });
	await boot();
	await press("See what changed");
	expect((await f.shown(".note-change")).textContent).toBe("Two2");
	server.down = true;
	await press("Undo");
	await settled();
	await f.shown(".note-acts button", "Undo");
	expect(act.settled).toBeNull();
	server.down = false;
	await press("Undo");
	await until(() => act.settled === "undone", "heard");
	await until(() => note()?.body === "One\nTwo", "undone");
});

test("a paragraph the person has rewritten stays, and all the knight had changed can be kept as it was beside it", async () => {
	server = pocketServer([{ title: "Plan", body: "One\nTwo\nThree" }]);
	did(2, "edit", uuid(1), { body: "One\n2\n3" }, { reply: 5 });
	server.change(uuid(1), { body: "One\nMine\n3" });
	await boot();
	await press("Undo");
	expect((await f.shown(".note-earlier q")).textContent).toBe("Two\nThree");
	expect(document.activeElement?.className).toBe("note-earlier");
	expect(note()?.body).toBe("One\nMine\n3");
	await press("Keep that as a note of its own");
	await until(() => server.notes.size === 2, "kept");
	expect([...server.notes.values()].at(-1)).toMatchObject({
		title: "Plan (as it was)",
		body: "Two\nThree",
	});
	expect(f.find(".note-earlier")).toBeNull();
});

test("a line that may stand already, or in no plain place, is offered beside the note, as is one written between two changes", async () => {
	const lines = (rows: string) => rows.replaceAll("|", "\n");
	const [tools, atlas] = ["# Tools|- Nails", "# Books|- Atlas"];
	// The note, what is done with it by turns, the knight first, and what the card offers.
	const cases: [string, string[], string][] = [
		[
			"- [ ] Milk|- [ ] Eggs|- [ ] Tea",
			[
				"- [ ] Milk|- [ ] Bread|- [ ] Tea",
				"- [ ] Milk|- [ ] Bread|- [ ] Tea|- [ ] Eggs, 12",
			],
			"Eggs",
		],
		[
			`# Food|- Milk|- Eggs|${tools}|${atlas}`,
			[
				`# Food|- Milk|${tools}|${atlas}`,
				`${atlas}|${tools}|# Food|- Milk, two`,
			],
			"- Eggs",
		],
		["A|B", ["A|B|K", "A|Mine|B|K", "A|B|K", "A|B|K, later"], "Mine"],
	];
	for (const [body, turns, offer] of cases) {
		server = pocketServer([{ title: "Plan", body: lines(body) }]);
		for (const [n, text] of turns.entries())
			if (n % 2) server.change(uuid(1), { body: lines(text) });
			else did(2 + n, "edit", uuid(1), { body: lines(text) }, { reply: 5 });
		await boot();
		await press("Undo");
		expect((await f.shown(".note-earlier q")).textContent).toBe(offer);
		expect(note()?.body).toBe(lines(turns.at(-1) ?? ""));
		await leave();
		localStorage.clear();
	}
});

test("“Got it” folds the card here and, once the server says so, everywhere", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	const act = did(2, "edit", uuid(1), { body: "Two" }, { reply: 5 });
	await boot();
	await press("Got it");
	expect(focused()).toContain("Changed “Plan”");
	await until(() => act.settled === "kept", "kept");
	await leave();
	act.settled = null;
	await boot();
	await until(() => f.find(".note-paper") !== null, "open");
	act.settled = "kept";
	await tell(uuid(1));
	expect(f.find(".note-paper")).toBeNull();
	await f.shown(".note-line");
});

test("four notes of a turn are one pile, three are not, and undoing all leaves alone what the person rewrote", async () => {
	server = pocketServer([1, 2, 3, 4].map((n) => ({ body: `Note ${n}` })));
	const acts = [1, 2, 3].map((n) =>
		did(2, "edit", uuid(n), { body: `Changed ${n}` }, { reply: 5 }),
	);
	await boot();
	await until(() => chat()[2] === "card:3", "three");
	acts.push(did(3, "edit", uuid(4), { body: "Changed 4" }, { reply: 5 }));
	server.change(uuid(2), { body: "Mine 2" });
	await tell(uuid(2), uuid(4));
	expect((await f.shown(".note-pile")).textContent).toContain(
		"Changed 4 notes",
	);
	expect(f.find(".note-many")).toBeNull();
	await press("Undo all");
	await until(() => acts.every(({ settled }, n) => n === 1 || settled), "done");
	expect((await f.shown(".note-after")).textContent).toContain("Undone: 3");
	await until(() => note(4)?.body === "Note 4", "undone");
	expect(note(2)?.body).toBe("Mine 2");
	expect(note(1)?.body).toBe("Note 1");
	expect(
		[...f.page.container.querySelectorAll(".note-many .note-line")].map(
			(line) => line.textContent,
		),
	).toEqual([
		"Note 1Undone",
		"Mine 2Left alone",
		"Note 3Undone",
		"Note 4Undone",
	]);
	await press("Undo the undo");
	await until(() => note(4)?.body === "Changed 4", "there again");
	expect(note(2)?.body).toBe("Mine 2");
});

test("a change below the sixth row is what the card shows, and a tick there is the note's", async () => {
	const lines = Array.from({ length: 12 }, (_, n) => `- [ ] Row ${n + 1}`);
	server = pocketServer([{ title: "Long", body: lines.join("\n") }]);
	lines[8] = "- [ ] Row nine";
	did(2, "edit", uuid(1), { body: lines.join("\n") }, { reply: 5 });
	await boot();
	await f.shown(".note-tick", "Row nine");
	expect(paper()).not.toContain("Row 1Row 2");
	expect(paper()).toContain("6 lines above");
	await press("Row nine");
	await until(() => note()?.body.includes("- [x] Row nine") === true, "ticked");
	expect(paper()).not.toContain("Row 1Row 2");
	// A tick is no change of the words.
	expect(f.find(".note-after")).toBeNull();
});

test("what changed shows the box of an item only where the knight ticked it", async () => {
	server = pocketServer([{ body: "- [ ] Tea\n- [ ] Milk\nEnd" }]);
	did(
		2,
		"edit",
		uuid(1),
		{ body: "- [x] Tea\n- [ ] Oat milk\nEnd" },
		{ reply: 5 },
	);
	await boot();
	await press("See what changed");
	await f.shown(".note-change");
	const changes = [...f.page.container.querySelectorAll(".note-change")];
	expect(changes.map((one) => one.textContent?.includes("Tea"))).toEqual([
		true,
		false,
	]);
	expect(
		changes.map((one) => one.querySelectorAll(".note-box[data-done]").length),
	).toEqual([1, 0]);
	expect(changes[1]?.querySelector(".note-box")).toBeNull();
});

// ── Writing in it ──

const compose = (node: HTMLTextAreaElement, type: string) =>
	f.page.act(
		() =>
			void node.dispatchEvent(new CompositionEvent(type, { bubbles: true })),
	);
const write = (node: HTMLTextAreaElement, value: string) =>
	f.page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(node, value);
		node.dispatchEvent(new Event("input", { bubbles: true }));
	});
const field = async () =>
	(await f.shown(".note-paper .pocket-body textarea")) as HTMLTextAreaElement;

test("the card is written in where it stands, and keeps its field while it finds its place and a word is composed", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	const act = did(6, "edit", uuid(1), { body: "Two" });
	await boot();
	await until(() => chat()[2] === "alone:1", "no answer is known");
	await f.page.click(await f.shown(".note-pen"));
	const node = await field();
	expect(document.activeElement).toBe(node);
	expect(node.selectionStart).toBe(3);
	await write(node, "Two, and");
	await until(() => note()?.body === "Two, and", "saved by itself");

	await compose(node, "compositionstart");
	await write(node, "Two, and ㄋㄧ");
	const made = node.defaultValue;
	messages.push(said(8, "agent", "Here."));
	await f.page.act(() =>
		store.dispatch({
			type: "message",
			room: guide.key,
			message: said(8, "agent", "Here."),
		}),
	);
	act.reply = 8;
	server.change(uuid(1), { body: "Zero\nTwo, and" });
	await tell(uuid(1));
	// Its answer is known now, but a field that moves loses its caret in a browser.
	expect(chat()).toEqual([1, 5, "alone:1", 8]);
	expect(await field()).toBe(node);
	expect(document.activeElement).toBe(node);
	expect(node.value).toBe("Two, and ㄋㄧ");
	expect(node.defaultValue).toBe(made);
	await write(node, "Two, and \u4f60");
	await compose(node, "compositionend");
	await until(() => note()?.body === "Zero\nTwo, and \u4f60", "both");
	expect(await field()).toBe(node);

	await press("Fold");
	expect(document.activeElement?.className).toBe("note-pen");
	expect(chat()).toEqual([1, 5, 8, "card:1"]);
	expect(paper()).toContain("Two, and \u4f60");
});

test("a field keeps the text it was made with, whatever becomes of the note", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	did(2, "edit", uuid(1), { body: "Two" }, { reply: 5 });
	await boot();
	await f.page.click(await f.shown(".note-pen"));
	const node = await field();
	const title = (await f.shown(".pocket-title textarea")) as typeof node;
	server.change(uuid(1), { title: "Plan B", body: "Three" });
	await tell(uuid(1));
	expect([title.value, node.value]).toEqual(["Plan B", "Three"]);
	expect([title.defaultValue, node.defaultValue]).toEqual(["Plan", "Two"]);
});

test("a knight's change of what is being written shows both texts, and no undo until one is chosen", async () => {
	server = pocketServer([{ body: "One" }]);
	did(2, "edit", uuid(1), { body: "Two" }, { reply: 5 });
	await boot();
	await f.page.click(await f.shown(".note-pen"));
	const node = await field();
	await f.page.act(() => {
		did(3, "edit", uuid(1), { body: "Three" }, { reply: 5 });
	});
	await write(node, "Mine");
	await tell(uuid(1));
	const clash = await f.shown(".note-paper .pocket-clash");
	expect(clash.textContent).toContain("Three");
	expect(node.value).toBe("Mine");
	await press("Fold");
	await f.shown(".note-card .pocket-clash");
	expect(f.find("[data-undo]")).toBeNull();
	await press("Take the other one", ".pocket-clash");
	await f.shown("[data-undo]");
	expect(paper()).toContain("Three");
});

test("on a phone the pencil opens the note over the chat, and the way back leads to the card", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	did(2, "edit", uuid(1), { body: "Two" }, { reply: 5 });
	await boot({ width: 390 });
	await f.page.click(await f.shown(".note-pen"));
	expect(window.location.pathname).toBe(`/app/pocket/${uuid(1)}`);
	await f.shown(".pocket-editor");
	await f.go("");
	await until(
		() => document.activeElement?.className === "note-pen",
		"the keyboard is on the card",
	);
});

// ── The conversation around it ──

test("the chat stays at its end when a card comes, and where it is read when one above folds", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	await boot();
	await settled();
	const box = (await f.shown(".room-scroll")) as HTMLElement;
	const height = () =>
		1000 + (f.find(".note-paper") ? 200 : 0) + (f.find(".note-line") ? 40 : 0);
	Object.defineProperties(box, {
		clientHeight: { configurable: true, value: 500 },
		scrollHeight: { configurable: true, get: height },
	});
	box.getBoundingClientRect = () => new DOMRect(0, 0, 400, 500);
	box.scrollTo = ((options: ScrollToOptions) => {
		box.scrollTop = Math.min(options.top ?? 0, height() - 500);
	}) as typeof box.scrollTo;
	box.scrollTop = 500;
	await f.page.act(() => void box.dispatchEvent(new Event("scroll")));

	did(2, "edit", uuid(1), { body: "Two" }, { reply: 5 });
	await tell(uuid(1));
	await f.shown(".note-paper");
	expect(box.scrollTop).toBe(700);

	// Read on from a message below the card.
	await f.page.act(() =>
		store.dispatch({
			type: "message",
			room: guide.key,
			message: said(9, "agent", "Further on."),
		}),
	);
	for (const [mid, top] of [
		[1, 0],
		[5, 100],
		[9, 200],
	]) {
		const row = await f.shown(`[data-mid="${mid}"]`);
		const y = () =>
			(top ?? 0) + (mid === 9 ? height() - 1000 : 0) - box.scrollTop;
		row.getBoundingClientRect = () => new DOMRect(0, y(), 300, 90);
		const bubble = row.querySelector<HTMLElement>(".bubble");
		if (bubble)
			bubble.getBoundingClientRect = () => new DOMRect(0, y(), 300, 90);
	}
	const card = await f.shown(".note-turn");
	card.getBoundingClientRect = () =>
		new DOMRect(0, 200 - box.scrollTop, 300, height() - 1000);
	await f.page.act(() => {
		box.dispatchEvent(new WheelEvent("wheel", { deltaY: -50 }));
		box.scrollTop = 390;
		box.dispatchEvent(new Event("scroll"));
	});
	const read = await f.shown('[data-mid="9"]');
	const y = read.getBoundingClientRect().top;
	await tell();
	const [act] = server.acts;
	if (act) act.settled = "kept";
	await tell(uuid(1));
	await f.shown(".note-line");
	expect(read.getBoundingClientRect().top).toBe(y);
});
