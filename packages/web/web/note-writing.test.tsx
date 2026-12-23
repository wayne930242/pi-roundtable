// Words typed in the chat's card of a note outlive what happens around it: another card of the note, an
// undo, a connection that goes and comes, a card that leaves the page.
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
/** The conversation cannot be read. */
let broken: boolean;
/** The person's word on an act does not arrive. */
let deaf: boolean;
/** While set, a page of acts is under way: it says what stood when it was asked for. */
let slow: Promise<void> | undefined;
const day = new Date().toISOString().slice(0, 10);
const at = (minute: number) =>
	`${day}T00:${String(minute).padStart(2, "0")}:00.000Z`;

beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/note-turn.tsx"),
		import("./components/pocket-editor.tsx"),
	]);
});
afterEach(async () => {
	await f.reset();
	await f.ready("nobody");
	localStorage.clear();
});
afterAll(() => f.close());

const said = (
	id: number,
	kind: "owner" | "agent",
	text: string,
): RoomMessage => ({
	id,
	room: guide.key,
	kind,
	...(kind === "agent" && { agent: "guide" }),
	author: kind === "agent" ? "The guide" : "owner",
	text,
	files: [],
	at: at(id),
});
/** What the knight does during a turn, at a minute. */
const did = (
	minute: number,
	id: string,
	fields: Parameters<PocketServer["knight"]>[2],
	more: Partial<PocketActChange> = {},
) =>
	Object.assign(
		server.knight("edit", id, fields, { agent: "guide", place: guide.key }),
		{ at: at(minute) },
		more,
	);
const boot = async (path = "/app/") => {
	messages = [said(1, "owner", "Please"), said(5, "agent", "Done.")];
	more = false;
	broken = false;
	deaf = false;
	slow = undefined;
	await f.boot({
		path,
		width: 1440,
		settings: {
			...config,
			...(config.app && { app: { ...config.app, pocket: true as const } }),
		},
		answer: async (path, query, init) => {
			if (path === `api/rooms/${encodeURIComponent(guide.key)}/messages`)
				return broken
					? Response.json({ error: "Bad gateway" }, { status: 502 })
					: { messages, more, cards: [] };
			if (deaf && path === "api/pocket/acts/settle")
				throw new TypeError("offline");
			const wait = path === "api/pocket/acts" ? slow : undefined;
			const answer = await server.answer(path, query, init);
			await wait;
			return answer;
		},
	});
};
const all = <T extends HTMLElement = HTMLElement>(selector: string) => [
	...f.page.container.querySelectorAll<T>(selector),
];
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 2500;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await f.page.act(() => Bun.sleep(5));
	}
};
const rest = (ms = 60) => f.page.act(() => Bun.sleep(ms));
const tell = async (...ids: string[]) => {
	await f.page.act(() => {
		for (const listen of [...frameListeners])
			listen({ type: "pocket", ids, acts: true });
	});
	await rest(220);
};
const press = async (text: string, within = ".note-turn") =>
	f.page.click(await f.shown(`${within} button`, text));
const note = (n = 1) => server.notes.get(uuid(n));
const put = (node: HTMLTextAreaElement, value: string) => {
	Object.getOwnPropertyDescriptor(
		HTMLTextAreaElement.prototype,
		"value",
	)?.set?.call(node, value);
	node.dispatchEvent(new Event("input", { bubbles: true }));
};
const write = (node: HTMLTextAreaElement, value: string) =>
	f.page.act(() => put(node, value));
/** Goes on in the field with a word that is still being composed. */
const compose = async (node: HTMLTextAreaElement, value: string) => {
	await f.page.act(
		() =>
			void node.dispatchEvent(
				new CompositionEvent("compositionstart", { bubbles: true }),
			),
	);
	await write(node, value);
};
/** Opens the card to be written in, and gives the first field of its text. */
const pen = async (n = 0) => {
	await f.shown(".note-pen");
	await f.page.click(all(".note-pen")[n] ?? null);
	return (await f.shown(
		".note-paper .pocket-body textarea",
	)) as HTMLTextAreaElement;
};
const composer = () =>
	all<HTMLTextAreaElement>("textarea").find(
		(one) => !one.closest(".note-paper"),
	);
/** The socket is there again. */
const connect = async () => {
	await f.ready();
	await rest(150);
};

// ── Another view of the same note ──

test("a tick in an older card keeps what was typed in the newest one, and both draw the note as it is", async () => {
	server = pocketServer([{ title: "Plan", body: "Start\n- [ ] Milk" }]);
	did(2, uuid(1), { body: "Start at 9\n- [ ] Milk" }, { reply: 5 });
	did(6, uuid(1), { body: "Start at 8\n- [ ] Milk" }, { reply: null });
	await boot();
	await until(() => all(".note-turn").length === 2, "two cards");
	await press("Changed “Plan”");
	const field = await pen(1);
	await write(field, "Start at 8, and call my mother first");
	const [older] = all(".note-turn");
	await until(
		() => note()?.body.includes("my mother first") === true,
		"saved by itself",
	);
	await write(field, "Start at 8, and call my mother first. Then go.");
	await f.page.click(older?.querySelector("button.note-tick") ?? null);
	await until(() => note()?.body.includes("[x]") === true, "ticked");
	expect(note()?.body).toBe(
		"Start at 8, and call my mother first. Then go.\n- [x] Milk",
	);
	expect(field.value).toBe("Start at 8, and call my mother first. Then go.");
	const box = older?.querySelector("button.note-tick");
	expect(box?.getAttribute("aria-checked")).toBe("true");
	expect(older?.textContent).toContain("Then go.");
});

test("presses that come before the page is drawn again are all kept", async () => {
	const body = "- [ ] Milk\n- [ ] Tea\nEnd";
	server = pocketServer([{ title: "Plan", body: "" }]);
	did(2, uuid(1), { body }, { reply: 5 });
	await boot();
	await f.shown("button.note-tick");
	await f.page.act(() => {
		for (const box of all("button.note-tick")) box.click();
	});
	await until(
		() => note()?.body === "- [x] Milk\n- [x] Tea\nEnd",
		"both boxes of the card",
	);

	await pen();
	const last = all<HTMLTextAreaElement>(".pocket-body textarea").at(-1);
	await f.page.act(() => {
		for (const box of all(".pocket-body .pocket-tick")) box.click();
		if (last) put(last, "End of it");
	});
	await until(
		() => note()?.body === "- [ ] Milk\n- [ ] Tea\nEnd of it",
		"the boxes of the sheet, and the words",
	);
});

test("two boxes of a note that is drawn, pressed one after the other, are both ticked", async () => {
	server = pocketServer([{ body: "- [ ] Milk\n- [ ] Tea" }]);
	await boot(`/app/pocket/${uuid(1)}`);
	await f.page.click(await f.shown('[aria-label="Preview"]'));
	await f.shown(".pocket-read li", "Tea");
	await f.page.act(() => {
		for (const item of all(".pocket-read li")) item.click();
	});
	await until(() => note()?.body === "- [x] Milk\n- [x] Tea", "both");
});

test("an undo takes the knight's paragraph also where the person wrote one above it", async () => {
	server = pocketServer([{ title: "Plan", body: "A\n\nB\n\nD" }]);
	const act = did(2, uuid(1), { body: "A\n\nB\n\nC\n\nD" }, { reply: 5 });
	server.change(uuid(1), { body: "Mine\n\nA\n\nB\n\nC\n\nD" });
	await boot();
	await press("Undo");
	await until(() => act.settled === "undone", "undone");
	await until(() => note()?.body === "Mine\n\nA\n\nB\n\nD", "taken");
});

// ── What the page knows of an act ──

test("an undo whose word got lost is forgotten once the server says another page settled the act", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	const act = did(2, uuid(1), { body: "One\nadded" }, { reply: 5 });
	act.settled = "kept";
	await boot();
	await press("Changed “Plan”");
	deaf = true;
	await press("Undo");
	await until(() => note()?.body === "One", "undone");
	await f.shown(".note-acts button", "Undo");
	deaf = false;
	act.settled = "undone";
	await tell(uuid(1));
	// It was put back there, and the person went on with it.
	act.settled = "kept";
	server.change(uuid(1), { body: "One\nadded, and more" });
	await tell(uuid(1));
	await press("Undo");
	await f.shown(".note-earlier");
	expect(act.settled).toBe("kept");
	expect(note()?.body).toBe("One\nadded, and more");
});

test("a page of acts that was asked for before a press does not take the press back", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	const act = did(2, uuid(1), { body: "Two" }, { reply: 5 });
	await boot();
	await f.shown(".note-paper");
	let arrive = () => {};
	slow = new Promise((resolve) => {
		arrive = resolve;
	});
	await tell(uuid(1));
	await press("Undo");
	await until(() => act.settled === "undone", "undone");
	slow = undefined;
	arrive();
	await rest();
	expect((await f.shown(".note-line")).textContent).toContain(
		"Put back “Plan”",
	);
});

test("what a knight did while the connection was away has its card once it is back", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	await boot();
	await rest();
	did(2, uuid(1), { body: "Two" }, { reply: 5 });
	await rest(200);
	expect(all(".note-turn")).toHaveLength(0);
	await connect();
	await f.shown(".note-turn", "Two");
});

// ── The sheet and the keyboard ──

const COMPOSED = "Two, sent, \u4f60";
const typed = async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	did(2, uuid(1), { body: "Two" }, { reply: 5 });
	await boot();
	const field = await pen();
	await write(field, "Two, sent");
	await compose(field, COMPOSED);
};

test("a conversation that cannot be read after a reconnect takes no composed word along, and its sheet stays closed", async () => {
	await typed();
	broken = true;
	await connect();
	expect(all(".note-paper")).toHaveLength(0);
	await until(() => note()?.body === COMPOSED, "kept");
	broken = false;
	await connect();
	await f.shown(".note-paper", COMPOSED);
	expect({
		fields: all(".note-paper textarea").length,
		takesKeyboard: !!document.activeElement?.closest(".note-paper"),
	}).toEqual({ fields: 0, takesKeyboard: false });
});

test("a sheet whose message is no longer loaded closes for good, and leaves the keyboard where the person writes", async () => {
	await typed();
	messages = [said(40, "owner", "Later"), said(41, "agent", "Later still.")];
	more = true;
	await connect();
	expect(all(".note-paper")).toHaveLength(0);
	await until(() => note()?.body === COMPOSED, "kept");
	const box = composer();
	await f.page.act(() => box?.focus());
	await f.page.act(() =>
		store.dispatch({
			type: "history_loaded",
			room: guide.key,
			messages: [said(1, "owner", "Please"), said(5, "agent", "Done.")],
			more: false,
			cards: [],
			older: true,
		}),
	);
	await f.shown(".note-paper", COMPOSED);
	expect({
		fields: all(".note-paper textarea").length,
		keyboardStays: document.activeElement === box && box !== undefined,
	}).toEqual({ fields: 0, keyboardStays: true });
});

test("a sheet stays under the person's hands when more of its turn becomes known", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }, { body: "Tea" }]);
	did(3, uuid(1), { body: "Two" }, { reply: 5 });
	await boot();
	const field = await pen();
	await compose(field, "Two \u4f60");
	did(2, uuid(2), { body: "Green tea" }, { reply: 5 });
	await tell(uuid(2));
	await f.shown(".note-turn", "Green tea");
	expect(field.isConnected).toBe(true);
	expect(document.activeElement === field).toBe(true);
	expect(field.value).toBe("Two \u4f60");
});

test("Escape closes the sheet, and then folds the card", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	const act = did(2, uuid(1), { body: "Two" }, { reply: 5 });
	await boot();
	const leaveBy = (node: Element | null) =>
		f.page.act(
			() =>
				void node?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
				),
		);
	await leaveBy(await pen());
	expect(all(".note-paper textarea")).toHaveLength(0);
	expect(document.activeElement?.className).toBe("note-pen");
	await leaveBy(document.activeElement);
	await f.shown(".note-line");
	expect(document.activeElement?.className).toBe("note-open");
	await until(() => act.settled === "kept", "kept");
});

test("an answer that comes late leaves the keyboard where the person writes by now", async () => {
	server = pocketServer([{ title: "Plan", body: "One" }]);
	const act = did(2, uuid(1), { body: "Two" }, { reply: 5 });
	await boot();
	await f.shown(".note-paper");
	const undo = await f.shown(".note-turn button", "Undo");
	const box = composer();
	await f.page.act(() => {
		undo.click();
		box?.focus();
	});
	await until(() => act.settled === "undone", "undone");
	await rest();
	expect(document.activeElement === box && box !== undefined).toBe(true);
});

test("the head of a pile stays in view when its list opens at the end of the chat", async () => {
	server = pocketServer([1, 2, 3, 4].map((n) => ({ body: `Note ${n}` })));
	for (const n of [1, 2, 3, 4])
		did(2, uuid(n), { body: `Changed ${n}` }, { reply: 5 });
	await boot();
	const pile = await f.shown(".note-pile");
	const box = await f.shown(".room-scroll");
	/** The chat is 1000 high above the pile, which has 100 and with its list 900. */
	const height = () => 1000 + (f.find(".note-many") ? 900 : 100);
	Object.defineProperties(box, {
		clientHeight: { configurable: true, value: 500 },
		scrollHeight: { configurable: true, get: height },
	});
	box.getBoundingClientRect = () => new DOMRect(0, 0, 400, 500);
	box.scrollTo = ((options: ScrollToOptions) => {
		box.scrollTop = Math.min(options.top ?? 0, height() - 500);
	}) as typeof box.scrollTo;
	const slot = pile.closest<HTMLElement>(".note-slot");
	if (slot)
		slot.getBoundingClientRect = () =>
			new DOMRect(0, 1000 - box.scrollTop, 400, height() - 1000);
	box.scrollTop = 600;
	await f.page.act(() => void box.dispatchEvent(new Event("scroll")));
	await f.page.click(pile);
	await f.shown(".note-many");
	expect(1000 - box.scrollTop).toBeGreaterThanOrEqual(0);
	expect(1000 - box.scrollTop).toBeLessThan(100);
	expect(document.activeElement === pile).toBe(true);
});
