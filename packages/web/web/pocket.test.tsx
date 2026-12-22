import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { PocketNote } from "../src/api-types.ts";
import { previewRows } from "../src/pocket/preview.ts";
import { store } from "./lib/app-store.ts";
import { frameListeners } from "./lib/frame-taps.ts";
import { type PocketServer, pocketServer, uuid } from "./pocket-fixture.ts";
import {
	config,
	desk,
	guide,
	type SteadyFixture,
	scribe,
	steadyFixture,
	task,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
let server: PocketServer;
beforeAll(async () => {
	f = await steadyFixture();
	await import("./pages/pocket.tsx");
	await import("./components/pocket-editor.tsx");
	await import("./components/pocket-task-sheet.tsx");
});
afterEach(async () => {
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

const pocketConfig = {
	...config,
	...(config.app && { app: { ...config.app, pocket: true as const } }),
};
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
};
const settle = (ms = 20) => f.page.act(() => Bun.sleep(ms));
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 2500;
	while (!done()) {
		if (Date.now() > end)
			throw new Error(`never: ${what}\n${f.page.container.textContent}`);
		await settle(10);
	}
};
const card = (n: number) =>
	f.shown(`.pocket-item[data-note="${uuid(n)}"] .pocket-card`);
const cards = () =>
	[
		...f.page.container.querySelectorAll<HTMLElement>(
			".pocket-wall .pocket-item",
		),
	]
		.filter((one) => !one.closest("[inert]"))
		.map((one) => one.dataset.note);
const editor = () => f.shown(".pocket-editor");
const fields = () =>
	[
		...f.page.container.querySelectorAll<HTMLTextAreaElement>(
			".pocket-body textarea",
		),
	].map((one) => one.value);
const field = async (at: number) => {
	await editor();
	const one = f.page.container.querySelectorAll<HTMLTextAreaElement>(
		".pocket-body textarea",
	)[at];
	if (!one) throw new Error(`no field ${at}`);
	return one;
};
/** What a keyboard does: the text of a field changes with the caret behind it. */
const write = (node: HTMLTextAreaElement, value: string, caret?: number) =>
	f.page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(node, value);
		node.setSelectionRange(caret ?? value.length, caret ?? value.length);
		node.dispatchEvent(new Event("input", { bubbles: true }));
	});
const key = (node: Element, name: string, init: KeyboardEventInit = {}) =>
	f.page.act(() => {
		node.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: name,
				bubbles: true,
				cancelable: true,
				...init,
			}),
		);
	});
const pointer = (
	node: Element,
	type: string,
	clientX: number,
	clientY = 300,
	timeStamp?: number,
) =>
	f.page.act(() => {
		const event = new PointerEvent(type, {
			pointerType: "touch",
			pointerId: 1,
			isPrimary: true,
			bubbles: true,
			cancelable: true,
			clientX,
			clientY,
		});
		if (timeStamp !== undefined)
			Object.defineProperty(event, "timeStamp", { value: timeStamp });
		node.dispatchEvent(event);
	});
const drag = async (
	node: Element,
	to: number,
	{ y = 300, ms = 400 }: { y?: number; ms?: number } = {},
) => {
	await pointer(node, "pointerdown", 150, 300, 1000);
	await pointer(node, "pointermove", (150 + to) / 2, (300 + y) / 2, 1000 + ms);
	await pointer(node, "pointermove", to, y, 1000 + 2 * ms);
	await pointer(node, "pointerup", to, y, 1000 + 2 * ms + 1);
};
const note = (n: number) => server.notes.get(uuid(n));
/** Another device saved: the server tells the page which notes to read again. */
const tell = async (...ids: string[]) => {
	await f.page.act(() => {
		for (const listen of [...frameListeners]) listen({ type: "pocket", ids });
	});
	await settle(250);
};
const button = (scope: string, text: string) =>
	f.shown(`${scope} button`, text);

test("the notebook is the third place of a phone's bar and the second of the rail, and is absent without the option", async () => {
	await boot();
	await f.shown(".steady-nav");
	const places = () =>
		[...f.page.container.querySelectorAll(".steady-nav a")].map((one) =>
			one.getAttribute("data-root"),
		);
	expect(places()).toEqual(["conversation", "tasks", "pocket", "more"]);
	expect(
		f.find('.steady-nav [aria-current="page"]')?.getAttribute("data-root"),
	).toBe("pocket");
	await f.resize(1440);
	expect(places()).toEqual(["conversation", "pocket", "more"]);
	await f.reset();
	await f.boot({ width: 390, path: "/app/pocket", settings: config });
	await until(() => places().length > 0, "the bar");
	expect(places()).toEqual(["conversation", "tasks", "more"]);
	expect(f.find(".pocket-wall")).toBeNull();
	expect(f.reads.filter((path) => path.startsWith("api/pocket"))).toEqual([]);
});

test("the wall shows pinned papers first, their lists, and what became of their task, in plain words", async () => {
	const running = {
		conversationId: "first",
		taskId: task.id,
		agent: "scribe",
		assignmentVersion: 1,
		status: "running",
		revision: 1,
		updatedAt: task.createdAt,
		placedAt: task.createdAt,
		placement: 1,
		readOnly: false,
		title: task.title,
	};
	const seed: Partial<PocketNote>[] = [
		{ title: "Quote", body: "## Heading\n**Bold** and `code`" },
		{ title: "Weekend", body: "- [x] coffee\n- [ ] cat litter", color: "sage" },
		{
			body: "One picture a week",
			tasks: [
				{
					id: task.id,
					title: "Add a picture",
					status: "open",
					assignee: "scribe",
					progress: "",
				},
			],
		},
		{ title: "Ask the doctor", body: "Sleep", pinned: true, color: "rose" },
	];
	await boot(seed, {
		answer: (path) =>
			path === "api/tasks/status" ? { cards: [running] } : undefined,
	});
	await card(4);
	expect(cards()).toEqual([4, 3, 2, 1].map(uuid));
	expect((await card(1)).textContent).toBe("QuoteHeadingBold and code");
	const list = await card(2);
	expect(list.closest<HTMLElement>("[data-paper]")?.dataset.paper).toBe("sage");
	expect(list.querySelectorAll(".pocket-row[data-done]")).toHaveLength(1);
	expect(list.textContent).toContain("cat litter");
	const chip = () => f.find(".pocket-wall .pocket-chip")?.textContent;
	await until(() => chip() === "In progress", "the knight at work");
	// A task no knight has begun says so.
	await f.reset();
	await boot(seed);
	await card(3);
	expect(chip()).toBe("Not started");
});

test("a preview shows no markup, no source of a block and no English marker", () => {
	const { rows, left } = previewRows(
		[
			"> [!NOTE]",
			"> Mind the [door](https://example.com/a)",
			"```mermaid",
			"flowchart LR",
			"  A --> B",
			"```",
			"",
			"---",
			"| a | b |",
			"|---|---|",
			"https://www.example.com/some/long/path?x=1",
			"1. [x] first",
			...Array.from({ length: 12 }, (_, n) => `- [ ] item ${n}`),
		].join("\n"),
	);
	expect(rows.slice(0, 5)).toEqual([
		{ kind: "text", text: "Mind the door" },
		{ kind: "block" },
		{ kind: "text", text: "a b" },
		{ kind: "text", text: "example.com/…" },
		{ kind: "check", text: "first", done: true },
	]);
	expect(left).toBeGreaterThan(0);
	expect(rows.length + left).toBe(17);
});

test("a thought typed below is a paper at once, Enter or the button keeps it, and a composed word is not cut", async () => {
	await boot([{ body: "Older" }]);
	await card(1);
	const box = (await f.shown(".pocket-quick textarea")) as HTMLTextAreaElement;
	const { promise, resolve } = Promise.withResolvers<void>();
	server.hold = promise;
	await write(box, "ㄋㄧ");
	await key(box, "Enter", { isComposing: true });
	expect(cards()).toHaveLength(1);
	await write(box, "First\nsecond line");
	await key(box, "Enter", { shiftKey: true });
	expect(cards()).toHaveLength(1);
	await key(box, "Enter");
	expect(cards()).toHaveLength(2);
	expect(box.value).toBe("");
	expect(
		f.find(".pocket-wall .pocket-item .pocket-card")?.textContent,
	).toContain("second line");
	await write(box, "By the button");
	await f.page.click(await f.shown(".pocket-quick button"));
	expect(cards()).toHaveLength(3);
	server.hold = undefined;
	resolve();
	await until(() => server.notes.size === 3, "both are saved");
	expect([...server.notes.values()].map((one) => one.body)).toEqual([
		"Older",
		"First\nsecond line",
		"By the button",
	]);
	await write(box, "   ");
	await key(box, "Enter");
	expect(cards()).toHaveLength(3);
});

test("a thought kept out of reach says so on its paper and goes out when the connection is back", async () => {
	await boot([{ body: "Older" }]);
	await card(1);
	server.down = true;
	const box = (await f.shown(".pocket-quick textarea")) as HTMLTextAreaElement;
	await write(box, "On the train");
	await key(box, "Enter");
	const mark = await f.shown(".pocket-item .pocket-unsent");
	expect(mark.textContent).toBe("Waiting to be sent");
	server.down = false;
	await f.page.act(() => void window.dispatchEvent(new Event("online")));
	await until(() => server.notes.size === 2, "it is sent");
	await until(() => !f.find(".pocket-unsent"), "the mark goes");
});

test("a paper opens to be written in, saves by itself, and says where it stands", async () => {
	await boot([{ title: "Trip", body: "Pack\nLeave" }]);
	await f.page.click(await card(1));
	expect(window.location.pathname).toBe(`/app/pocket/${uuid(1)}`);
	const state = () => f.find(".pocket-state")?.textContent;
	await editor();
	expect(state()).toBe("All saved");
	const title = (await f.shown(
		".pocket-title textarea",
	)) as HTMLTextAreaElement;
	expect(title.value).toBe("Trip");
	// The Enter that commits a composed word stays in the title, as Safari reports it too.
	await f.page.act(() => title.focus());
	await key(title, "Enter", { keyCode: 229 });
	expect(document.activeElement).toBe(title);
	expect(fields()).toEqual(["Pack\nLeave"]);
	const { promise, resolve } = Promise.withResolvers<void>();
	server.hold = promise;
	await write(await field(0), "Pack\nLeave at nine");
	expect(state()).toBe("Saving…");
	const typed = Date.now();
	await until(() => server.writes().length === 1, "the save");
	expect(Date.now() - typed).toBeLessThan(900);
	server.hold = undefined;
	resolve();
	await until(() => state() === "All saved", "saved");
	expect(note(1)?.body).toBe("Pack\nLeave at nine");
	server.down = true;
	await write(title, "Trip north");
	await until(() => state() === "Waiting to be sent", "unsent");
	server.down = false;
	// Leaving does not wait for anything.
	await f.go("pocket");
	await until(() => note(1)?.title === "Trip north", "saved on leaving");
	expect((await card(1)).textContent).toContain("Trip north");
});

test("a list is ticked, written and grown in place, and every other byte stays", async () => {
	const body = "Buy:\r\n- [ ] milk\r\n- [x] tea\n```cards\n- title: A\n```";
	await boot([{ title: "List", body }], { path: `/app/pocket/${uuid(1)}` });
	await editor();
	// A note with a block opens drawn; the pencil turns it into text.
	await f.page.click(await f.shown('[aria-label="Write"]'));
	expect(fields()).toEqual([
		"Buy:",
		"milk",
		"tea",
		"```cards\n- title: A\n```",
	]);
	const ticks = () =>
		[
			...f.page.container.querySelectorAll('.pocket-body [role="checkbox"]'),
		].map((one) => one.getAttribute("aria-checked"));
	expect(ticks()).toEqual(["false", "true"]);
	await f.page.click(f.find('.pocket-body [role="checkbox"]'));
	expect(ticks()).toEqual(["true", "true"]);
	await until(() => note(1)?.body !== body, "saved");
	expect(note(1)?.body).toBe(body.replace("[ ] milk", "[x] milk"));

	// Enter in an item starts the next one; Enter in an empty one ends the list.
	await write(await field(1), "milk\nbread");
	expect(fields().slice(0, 4)).toEqual(["Buy:", "milk", "bread", "tea"]);
	expect(document.activeElement).toBe(await field(2));
	expect(ticks()).toEqual(["true", "false", "true"]);
	await write(await field(3), "tea\n");
	expect(document.activeElement).toBe(await field(4));
	await write(await field(4), "\n");
	expect(fields().slice(3)).toEqual(["tea", "\n```cards\n- title: A\n```"]);
	expect(document.activeElement).toBe(await field(4));
	// Backspace at the start of an item makes it a line again.
	const bread = await field(2);
	await f.page.act(() => {
		bread.focus();
		bread.setSelectionRange(0, 0);
	});
	await key(bread, "Backspace");
	expect(fields()).toEqual([
		"Buy:",
		"milk",
		"bread",
		"tea",
		"\n```cards\n- title: A\n```",
	]);
	expect(ticks()).toEqual(["true", "true"]);
	// A line written as an item becomes one.
	await write(await field(2), "- [ ] rye");
	expect(ticks()).toEqual(["true", "false", "true"]);
	expect((await field(2)).value).toBe("rye");
});

test("the drawn view shows the note as a message is drawn, its list still ticks, and links open", async () => {
	await boot([
		{ body: "**Read** https://example.com/a\n\n- [ ] one\n- [ ] two" },
	]);
	await f.page.click(await card(1));
	await editor();
	const link = (await f.shown(".pocket-links a")) as HTMLAnchorElement;
	expect(link.href).toBe("https://example.com/a");
	expect(link.target).toBe("_blank");
	await f.page.click(await f.shown('[aria-label="Preview"]'));
	expect(f.find(".pocket-body")).toBeNull();
	expect((await f.shown(".pocket-read .prose strong")).textContent).toBe(
		"Read",
	);
	const items = f.page.container.querySelectorAll(".pocket-read li");
	await f.page.click(items[1] ?? null);
	await until(() => note(1)?.body.endsWith("- [x] two") === true, "ticked");
});

test("words that arrive from elsewhere leave the caret and a word being composed alone", async () => {
	await boot([{ body: "One\nTwo\nThree" }]);
	await f.page.click(await card(1));
	const node = await field(0);
	await f.page.act(() => {
		node.focus();
		node.setSelectionRange(5, 5);
	});
	server.change(uuid(1), { body: "Zero\nOne\nTwo\nThree" });
	await tell(uuid(1));
	expect(node.value).toBe("Zero\nOne\nTwo\nThree");
	expect([node.selectionStart, node.selectionEnd]).toEqual([10, 10]);
	expect(document.activeElement).toBe(node);

	await f.page.act(() => {
		node.dispatchEvent(
			new CompositionEvent("compositionstart", { bubbles: true }),
		);
	});
	await f.page.act(() => {
		node.value = "Zero\nOne\nTㄋㄧwo\nThree";
		node.dispatchEvent(
			new InputEvent("input", { bubbles: true, isComposing: true }),
		);
	});
	server.change(uuid(1), { body: "Zero\nOne\nTwo\nThree\nFour" });
	await tell(uuid(1));
	expect(node.value).toBe("Zero\nOne\nTㄋㄧwo\nThree");
	expect(server.writes()).toEqual([]);
	await f.page.act(() => {
		node.value = "Zero\nOne\nT\u4f60wo\nThree";
		node.setSelectionRange(11, 11);
		node.dispatchEvent(
			new CompositionEvent("compositionend", { bubbles: true, data: "\u4f60" }),
		);
	});
	const both = "Zero\nOne\nT\u4f60wo\nThree\nFour";
	expect(node.value).toBe(both);
	expect(node.selectionStart).toBe(11);
	await until(() => note(1)?.body === both, "both are saved");
});

test("the same line written twice shows both texts, and the person chooses", async () => {
	await boot([{ body: "At noon" }]);
	await f.page.click(await card(1));
	const node = await field(0);
	server.change(uuid(1), { body: "At one" });
	await write(node, "At two");
	const other = await f.shown(".pocket-clash");
	expect(other.textContent).toContain("At one");
	expect(node.value).toBe("At two");
	await f.page.click(await button(".pocket-clash", "Keep both"));
	await until(() => server.notes.size === 2, "both are kept");
	expect(f.find(".pocket-clash")).toBeNull();
	expect([...server.notes.values()].map((one) => one.body).sort()).toEqual([
		"At one",
		"At two",
	]);
});

test("a swipe puts a paper away with an undo; a short one and a scroll leave it", async () => {
	await boot([{ body: "Stay" }, { body: "Go" }]);
	const go = await card(2);
	await pointer(go, "pointerdown", 150);
	await pointer(go, "pointermove", 190);
	expect(go.style.transform).toBe("translate3d(40px, 0, 0)");
	await f.page.act(() => Bun.sleep(130));
	await pointer(go, "pointerup", 190);
	expect(go.style.transform).toBe("");
	await drag(go, 180, { y: 520 });
	expect(go.style.transform).toBe("");
	await settle(200);
	expect(cards()).toHaveLength(2);
	expect(window.location.pathname).toBe("/app/pocket");

	await drag(go, 10);
	await until(() => cards().length === 1, "it left");
	await until(() => note(2)?.archivedAt !== null, "archived");
	await f.page.click(await button(".toast", "Undo"));
	await until(() => note(2)?.archivedAt === null, "restored");
	expect(cards()).toHaveLength(2);
});

test("a menu does what a swipe does, by a key too, and the archive brings a paper back", async () => {
	await boot([{ title: "Paper", body: "Go" }], { width: 1440 });
	await key(await card(1), "F10", { shiftKey: true });
	await f.page.click(await f.shown('[role="menuitem"]', "Pin"));
	await until(() => note(1)?.pinned === true, "pinned");
	await f.page.act(() => {
		f.find(".pocket-card")?.dispatchEvent(
			new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
		);
	});
	await f.page.click(await f.shown('[role="menuitem"]', "Archive"));
	await until(() => note(1)?.archivedAt !== null, "archived");
	expect(cards()).toEqual([]);
	await f.page.click(await f.shown('[aria-label="Notebook menu"]'));
	await f.page.click(await f.shown('[role="menuitem"]', "Archived notes"));
	await card(1);
	await f.page.click(await button(".pocket-item", "Restore"));
	await until(() => note(1)?.archivedAt === null, "restored");
	await f.page.click(await f.shown('.pocket-head [aria-label="Back"]'));
	expect(cards()).toEqual([uuid(1)]);
});

test("the editor pins, colours and archives, and a search finds a paper the wall has not read", async () => {
	const seed = Array.from({ length: 34 }, (_, n) => ({ body: `Paper ${n}` }));
	await boot([{ body: "The needle" }, ...seed]);
	await f.page.click(await f.shown('[aria-label="Search the notebook"]'));
	await f.type(".pocket-search input", "needle");
	await card(1);
	expect(cards()).toEqual([uuid(1)]);
	await f.page.click(await card(1));
	await f.page.click(await f.shown('.pocket-editor [aria-label="Pin"]'));
	await f.page.click(await f.shown('.pocket-editor [aria-label="Rose paper"]'));
	await until(
		() => note(1)?.pinned === true && note(1)?.color === "rose",
		"saved",
	);
	await f.page.click(await f.shown('.pocket-editor [aria-label="Archive"]'));
	await until(() => note(1)?.archivedAt !== null, "archived");
	expect(window.location.pathname).toBe("/app/pocket");
	await f.shown(".toast button", "Undo");
});

for (const how of [
	"kept for later",
	"started",
	"made but not started",
	"made and turned away",
]) {
	test(`a paper becomes a task that is ${how}, and shows it`, async () => {
		const start = how !== "kept for later";
		const refused = how === "made but not started";
		const turned = how === "made and turned away";
		const made: { path: string; body: unknown }[] = [];
		const id = uuid(900);
		const session = {
			taskId: id,
			agent: "scribe",
			conversationId: "new-one",
			assignmentVersion: 1,
			createdAt: task.createdAt,
		};
		await boot([{ title: "Weekly letter", body: "Always one picture" }], {
			rooms: [guide, desk, scribe],
			answer: (path, _query, init) => {
				if (!path.startsWith(`api/tasks/${id}`)) return undefined;
				if (init?.method !== "POST")
					return { ...task, id, title: "Weekly letter", sessions: [] };
				made.push({ path, body: JSON.parse(String(init.body)) });
				if (refused) return Response.json({ error: "Busy" }, { status: 503 });
				if (turned && path.endsWith("/start"))
					return Response.json({ error: "Changed" }, { status: 409 });
				return path.endsWith("/sessions")
					? { version: 2, session }
					: { version: 2, session, status: "answered" };
			},
		});
		await f.page.click(await card(1));
		await editor();
		await f.page.click(await button(".pocket-editor", "Make it a task"));
		const sheet = await f.shown("dialog[open]", "Make the note a task");
		expect(sheet.textContent).toContain(
			"What the note says goes to the knight with it.",
		);
		const knights = [
			...sheet.querySelectorAll<HTMLElement>('[role="radio"]'),
		].map((one) => one.textContent);
		// The fixed entries take no tasks.
		expect(knights).toEqual(["Nobody yet", "Blue pencil"]);
		if (start) {
			await f.page.click(await button("dialog[open]", "Start"));
			expect(server.writes()).toEqual([]);
			await f.page.click(
				sheet.querySelectorAll<HTMLElement>('[role="radio"]')[1] ?? null,
			);
		}
		await f.page.click(
			await button("dialog[open]", start ? "Start" : "Keep for later"),
		);
		// The task is there either way: a second press here could only start it for the wrong knight.
		await until(() => !document.querySelector("dialog[open]"), "sheet closed");
		const told = { kept: "Kept with", started: "Handed to", made: "could not" };
		await f.shown(".toast", told[how.split(" ")[0] as keyof typeof told]);
		if (turned) await f.page.act(() => Bun.sleep(900));
		// What was said last; notices of the tests before can still be there.
		expect(
			[...document.querySelectorAll(".toast")].at(-1)?.textContent,
		).toContain(told[how.split(" ")[0] as keyof typeof told]);
		const sent = server.writes().find((call) => call.path.endsWith("/task"));
		expect(sent?.body).toMatchObject({
			title: "Weekly letter",
			assignee: start ? "scribe" : null,
			description: "Always one picture",
		});
		expect(made.map((one) => one.path)).toEqual(
			[
				`api/tasks/${id}/sessions`,
				`api/tasks/${id}/sessions/new-one/start`,
			].slice(0, refused ? 1 : start ? 2 : 0),
		);
		expect(note(1)?.body).toBe("Always one picture");
		await f.shown(".pocket-editor .pocket-chip");
		await f.page.click(await button(".toast", "See the task"));
		expect(window.location.pathname).toBe(
			`/app/tasks/${encodeURIComponent(`task:${id}`)}`,
		);
	});
}

test("a task shows the note it came from, and its menu makes a note of it", async () => {
	await boot(
		[
			{
				title: "Origin",
				body: "Words",
				// The task was made later; a note made from it is younger than it.
				createdAt: "2026-10-11T01:00:00.000000Z",
				tasks: [
					{
						id: task.id,
						title: task.title,
						status: "open",
						assignee: "scribe",
						progress: "",
					},
				],
			},
		],
		{ path: `/app/tasks/${encodeURIComponent(`task:${task.id}`)}` },
	);
	const chip = await f.shown(".pocket-from", "From a note");
	await f.page.click(await f.shown('[aria-label="Task actions"]'));
	await f.page.click(await button("dialog[open]", "Make it a note"));
	await until(() => server.notes.size === 2, "a note is made");
	expect(server.writes().at(-1)).toMatchObject({
		path: "pocket/from-task",
		body: { taskId: task.id },
	});
	await f.shown(".pocket-from", "Made into a note");
	await f.page.click(chip);
	expect(window.location.pathname).toBe(`/app/pocket/${uuid(1)}`);
	await f.page.click(await f.shown('.pocket-editor [aria-label="Back"]'));
	expect(window.location.pathname).toContain("/app/tasks/");
});

test("on a wide screen the paper opens beside its wall, and over the conversation from the panel, which stays", async () => {
	await boot([{ title: "One", body: "Words" }], { width: 1440 });
	await f.page.click(await card(1));
	await editor();
	expect(cards()).toEqual([uuid(1)]);
	const pane = f.find('.steady-pane[data-place="aside"]');
	expect(pane?.hasAttribute("inert")).toBe(false);
	expect(
		f.find('.steady-nav [aria-current="page"]')?.getAttribute("data-root"),
	).toBe("pocket");

	await f.go("");
	const home = `.room[data-room="${guide.key}"]`;
	await f.page.click(await f.shown(`${home} [aria-label="Pocket notebook"]`));
	const panel = await f.shown(".pocket-panel .pocket-card");
	await f.page.click(panel);
	await editor();
	expect(f.find('.steady-pane[data-pane="page:pocket"]')?.dataset.place).toBe(
		"main",
	);
	await f.shown(".pocket-panel .pocket-card");
	await f.shown(".task-index");
	await f.page.click(await f.shown('.pocket-editor [aria-label="Back"]'));
	expect(window.location.pathname).toBe("/app/");
	await f.shown(home);

	// The device remembers the panel.
	await f.reset();
	await boot([{ title: "One", body: "Words" }], { width: 1440, path: "/app/" });
	await f.shown(".pocket-panel .pocket-card");
	await f.page.click(await f.shown('.pocket-panel [aria-label="Put away"]'));
	expect(f.find(".pocket-panel")?.hasAttribute("inert")).toBe(true);
});

test("another login sees nothing of the notes and finds no copy on the device", async () => {
	await boot([{ body: "Private paper" }]);
	await card(1);
	server.down = true;
	const box = (await f.shown(".pocket-quick textarea")) as HTMLTextAreaElement;
	await write(box, "Private thought");
	await key(box, "Enter");
	expect(JSON.stringify({ ...localStorage })).toContain("Private thought");
	await f.page.act(() =>
		store.dispatch({
			type: "ready",
			protocol: 1,
			principal: "someone-else",
			name: "Someone else",
			uploads: { perMessage: 3, maxBytes: 1000 },
		}),
	);
	expect(f.page.container.textContent).not.toContain("Private");
	expect(JSON.stringify({ ...localStorage })).not.toContain("Private");
});
