// The parts that open and close: they work with the keyboard, tell what they are, stay as they are
// when an answer arrives, and what is typed inside them outlasts their closing.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { El, Id } from "../../../../src/space/types.ts";
import {
	addPlace,
	type PartsPage,
	partsPage,
	spaceOf,
	text,
} from "./parts-fixture.tsx";

let f: PartsPage;
beforeAll(async () => {
	f = await partsPage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const DEF = spaceOf(
	{
		tabs: {
			type: "Tabs",
			props: { names: ["Friday", "Saturday", "Sunday"] },
			children: ["t1", "t2", "t3"],
		},
		t1: text("first day"),
		t2: text("second day"),
		t3: text("third day"),
		shut: { type: "Fold", props: { title: "Tickets" }, children: ["f1"] },
		f1: text("two seats"),
		wide: {
			type: "Fold",
			props: { title: "If it rains", open: true },
			children: ["f2"],
		},
		f2: text("go inside"),
		ask: {
			type: "Dialog",
			props: { label: "Add a place", title: "A new place" },
			children: ["say", "entry"],
		},
		say: text("Whatever comes to mind."),
		entry: { type: "Entry", props: { title: "Where", kinds: ["place"] } },
		number: {
			type: "Text",
			props: {
				// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
				text: { $template: "${/data/count/text} places" },
			},
		},
	} satisfies Record<Id, El>,
	["tabs", "shut", "wide", "ask", "number"],
);
const start = () => f.start(DEF);
const one = (server = f.server) => addPlace(server, { name: "New" });
const arrive = async () => {
	await f.arrives(() => one());
	expect(f.words("number")).toBe("11 places");
};
const tabs = () => f.all('[data-el="tabs"] [role="tab"]');
const panel = () => f.in("tabs", '[role="tabpanel"]:not([hidden])');
const fold = (el: Id) => f.in(el, "button");
const opened = (el: Id) => fold(el)?.getAttribute("aria-expanded");
/** What the heading of a fold opens. */
const body = (el: Id) =>
	f.find(`[id="${fold(el)?.getAttribute("aria-controls")}"]`);
const sheet = () => f.find<HTMLDialogElement>("dialog[open]");
const openSheet = async () => {
	const button = f.in("ask", "button");
	button?.focus();
	await f.page.click(button);
	await f.until(sheet, "the sheet");
	return button;
};
const typed = () => f.find<HTMLInputElement>('dialog[open] [name="name"]');
const shut = () => f.until(() => !sheet(), "closed");

test("one tab is shown at a time, by a press and by the arrow keys", async () => {
	await start();
	expect(tabs().map((tab) => tab.textContent)).toEqual([
		"Friday",
		"Saturday",
		"Sunday",
	]);
	expect(panel()?.textContent).toBe("first day");
	await f.page.click(tabs()[1] ?? null);
	expect(panel()?.textContent).toBe("second day");
	expect(panel()?.id).toBe(tabs()[1]?.getAttribute("aria-controls") ?? "");
	expect(panel()?.getAttribute("aria-labelledby")).toBe(tabs()[1]?.id ?? "");
	await f.key(tabs()[1] ?? null, "ArrowRight");
	expect(panel()?.textContent).toBe("third day");
	expect(document.activeElement === tabs()[2]).toBe(true);
	await f.key(tabs()[2] ?? null, "Home");
	expect(panel()?.textContent).toBe("first day");
	expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
});

test("a fold opens and closes at its heading, and tells which it is", async () => {
	await start();
	expect(opened("shut")).toBe("false");
	expect(fold("shut")?.textContent).toBe("Tickets");
	expect(body("shut")?.hidden).toBe(true);
	expect(opened("wide")).toBe("true");
	expect(body("wide")?.hidden).toBe(false);
	expect(body("wide")?.textContent).toBe("go inside");
	await f.page.click(fold("shut"));
	expect(opened("shut")).toBe("true");
	expect(body("shut")?.hidden).toBe(false);
	expect(body("shut")?.textContent).toBe("two seats");
	expect(fold("shut")?.closest("h2")?.tagName).toBe("H2");
	await f.page.click(fold("wide"));
	expect(body("wide")?.hidden).toBe(true);
});

test("an answer that arrives leaves tabs, folds, the sheet and the focus as they are", async () => {
	await start();
	await f.page.click(tabs()[1] ?? null);
	await f.page.click(fold("shut"));
	await openSheet();
	await f.type('dialog[open] [name="name"]', "half a na");
	const field = typed();
	field?.focus();
	await arrive();
	expect(panel()?.textContent).toBe("second day");
	expect(opened("shut")).toBe("true");
	expect(sheet() !== null).toBe(true);
	expect(typed() === field).toBe(true);
	expect(field?.value).toBe("half a na");
	expect(document.activeElement === field).toBe(true);
});

test("a new version leaves the tab and the folds as they are, wherever they stand in it", async () => {
	await start();
	await f.arrives((server) => {
		const kept = server.space();
		const def = structuredClone(DEF);
		const [page] = def.pages;
		if (!page?.els.tabs || !page.els.wide) throw new Error("no page");
		// He looks at the first day, which now comes last; and what was open is made to begin shut.
		page.els.tabs.children = ["t3", "t2", "t1"];
		page.els.tabs.props.names = ["Sunday", "Saturday", "Friday"];
		page.els.wide.props.open = false;
		kept.view = { ...kept.view, def, version: 2 };
	});
	expect(tabs()[0]?.textContent).toBe("Sunday");
	expect(panel()?.textContent).toBe("first day");
	expect(opened("wide")).toBe("true");
});

test("a tab and a fold are as he left them when he comes back to the page", async () => {
	await start();
	await f.page.click(tabs()[2] ?? null);
	await f.page.click(fold("shut"));
	await f.page.click(fold("wide"));
	await f.page.click(f.button("Second page"));
	await f.page.click(f.button("First page"));
	expect(panel()?.textContent).toBe("third day");
	expect([opened("shut"), opened("wide")]).toEqual(["true", "false"]);
});

test("a dialog is a sheet by its title, which gives the focus back to its button", async () => {
	await start();
	expect(f.text()).not.toContain("Whatever comes to mind.");
	const button = await openSheet();
	expect(button?.getAttribute("aria-haspopup")).toBe("dialog");
	expect(sheet()?.getAttribute("aria-label")).toBe("A new place");
	expect(sheet()?.textContent).toContain("Whatever comes to mind.");
	await f.page.click(f.button("Close", "dialog[open]"));
	await shut();
	expect(document.activeElement === button).toBe(true);
	await openSheet();
	await f.page.act(() => {
		sheet()?.dispatchEvent(new Event("cancel", { cancelable: true }));
	});
	await shut();
	expect(document.activeElement === button).toBe(true);
});

test("words typed in the entry of a dialog outlast its closing and a reload, until they are saved", async () => {
	await start();
	await openSheet();
	await f.type('dialog[open] [name="name"]', "Botanical garden");
	expect(f.book.unsaved()).toBe(1);
	await f.page.click(f.button("Close", "dialog[open]"));
	await shut();
	expect(f.book.unsaved()).toBe(1);
	// They have their place, so they are not told as left over.
	expect(f.text()).not.toContain("What you were writing is still here");
	await openSheet();
	expect(typed()?.value).toBe("Botanical garden");
	await f.start(f.server);
	expect(sheet() === null).toBe(true);
	await openSheet();
	expect(typed()?.value).toBe("Botanical garden");
	await f.page.click(f.button("Save it", "dialog[open]"));
	await f.until(() => typed()?.value === "", "saved");
	expect(f.book.unsaved()).toBe(0);
	expect(f.server.writes()).toHaveLength(1);
	// The page behind an open sheet cannot be pressed, so the notice and its way back stand in it.
	expect(sheet()?.textContent).toContain("Recorded Botanical garden");
	await f.page.click(f.button("Undo", "dialog[open]"));
	await f.until(() => f.words("number") === "10 places", "taken back");
});

test("words in a tab and in a fold outlast another tab and the closing of the fold", async () => {
	const entry = (title: string): El => ({
		type: "Entry",
		props: { title, kinds: ["place"] },
	});
	await f.start(
		spaceOf(
			{
				tabs: {
					type: "Tabs",
					props: { names: ["Write", "Read"] },
					children: ["w1", "r1"],
				},
				w1: entry("In a tab"),
				r1: text("reading"),
				fold: {
					type: "Fold",
					props: { title: "More", open: true },
					children: ["w2"],
				},
				w2: entry("In a fold"),
			},
			["tabs", "fold"],
		),
	);
	const field = (el: Id) => `[data-el="${el}"] [name="name"]`;
	const value = (el: Id) => f.find<HTMLInputElement>(field(el))?.value;
	await f.type(field("w1"), "from the tab");
	await f.type(field("w2"), "from the fold");
	await f.page.click(tabs()[1] ?? null);
	await f.page.click(fold("fold"));
	expect(panel()?.textContent).toBe("reading");
	expect(body("fold")?.hidden).toBe(true);
	expect(f.book.unsaved()).toBe(2);
	expect(f.text()).not.toContain("What you were writing is still here");
	await f.page.click(tabs()[0] ?? null);
	await f.page.click(fold("fold"));
	expect([value("w1"), value("w2")]).toEqual(["from the tab", "from the fold"]);
});
