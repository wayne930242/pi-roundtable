// The parts that hold others or mark something: what stands in them, once or once for each row, and
// what a reader of the page is told by them.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { trip } from "../../../../scripts/fixture-trip.ts";
import { tripRecords } from "../../../../scripts/fixture-trip-records.ts";
import { checkDef } from "../../../../src/space/definition.ts";
import { reading } from "../../../../src/space/fixtures/defs/every-part.ts";
import type { El, Id } from "../../../../src/space/types.ts";
import { spaceServer, uuid } from "../../space-fixture.ts";
import {
	type PartsPage,
	partsPage,
	serverOf,
	spaceOf,
	text,
} from "./parts-fixture.tsx";

let f: PartsPage;
beforeAll(async () => {
	f = await partsPage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const row = (field: string) => ({ $state: `/data/places/row/${field}` });

for (const empty of [true, false])
	test(`every page of the trip draws ${empty ? "with nothing in it" : "with its records"}`, async () => {
		expect(checkDef(trip, undefined, { runner: false })).toMatchObject({
			ok: true,
		});
		const server = spaceServer([{ def: trip, empty: true }]);
		if (!empty)
			server.space().records.push(
				...tripRecords(Date.UTC(2026, 0, 20)).map(({ kind, at, vals }, n) => ({
					kind,
					at,
					vals,
					id: uuid(300 + n),
					version: 1,
				})),
			);
		await f.start(server);
		for (const { id, name } of trip.pages) {
			if (id !== "plan") await f.page.click(f.button(name));
			expect(f.all("[data-broken]").length).toBe(0);
			expect(f.text()).not.toContain("cannot be shown yet");
			expect(f.text()).not.toMatch(/undefined|NaN|null|\$\{|\[object/);
		}
	});

test("every part there is has a drawing of its own here", async () => {
	// Names, not elements: a failure that prints an element prints the whole page and never ends.
	const later = () => f.all(".space-later").map((one) => one.dataset.part);
	await f.start(spaceServer([{ def: reading }]));
	expect(later()).toEqual([]);
	// The page of this name, and not the menu in the head of the Space.
	await f.page.click(f.button("More", ".space-tabs"));
	expect(later()).toEqual([]);
	await f.until(() => f.part("wheel")?.textContent, "the custom part");
	expect(f.words("wheel")).toContain("Wheel of moods");
});

test("a stack, a grid and a section hold their children in the order they are given", async () => {
	await f.start(
		spaceOf(
			{
				beside: {
					type: "Stack",
					props: { dir: "across" },
					children: ["a", "b"],
				},
				grid: { type: "Grid", props: { cols: 3 }, children: ["c", "d", "e"] },
				part: {
					type: "Section",
					props: { title: "Before we go" },
					children: ["g"],
				},
				...Object.fromEntries(
					["a", "b", "c", "d", "e", "g"].map((id) => [id, text(`text ${id}`)]),
				),
			},
			["beside", "grid", "part"],
		),
	);
	expect(f.words("beside")).toBe("text atext b");
	expect(f.words("grid")).toBe("text ctext dtext e");
	expect(f.in("part", "h2")?.textContent).toBe("Before we go");
	expect(f.words("part")).toContain("text g");
	expect(f.in("beside", ".space-held")?.dataset.dir).toBe("across");
	expect(f.in("grid", ".space-held")?.style.getPropertyValue("--n")).toBe("3");
});

const LINES: Record<Id, El> = {
	lines: {
		type: "Stack",
		props: {},
		repeat: { query: "places" },
		children: ["line"],
	},
	line: {
		type: "Stack",
		props: { dir: "across" },
		children: ["name", "sort", "far"],
	},
	name: { type: "Text", props: { text: row("name") } },
	sort: {
		type: "Badge",
		props: { text: row("sort") },
		visible: { $state: "/data/places/row/sort", ne: "walk" },
	},
	far: {
		type: "Text",
		// biome-ignore lint/suspicious/noTemplateCurlyInString: filled in when the page is drawn
		props: { text: { $template: "${/data/places/row/far} min" } },
	},
};

test("a line for each row keeps its places, also where one of them is not shown", async () => {
	await f.start(spaceOf(LINES, ["lines"]));
	const lines = f.all('[data-el="line"]');
	expect(lines).toHaveLength(10);
	const cells = (line: HTMLElement | undefined) =>
		[...(line?.querySelectorAll(".space-cell") ?? [])].map(
			(cell) => cell.textContent,
		);
	expect(cells(lines[0])).toEqual(["Old market", "food", "9 min"]);
	expect(cells(lines[1])).toEqual(["Harbour", "", "24 min"]);
	// The first words take the room that is left.
	expect(f.in("lines", ".space-held")?.style.getPropertyValue("--cols")).toBe(
		"minmax(40%, 1fr) auto auto",
	);
	// Nothing filters it, so it has no count.
	expect(f.in("lines", '[role="status"]') === null).toBe(true);
});

test("without any row a repeated part says so, and one that could not be read asks to try again", async () => {
	await f.start(serverOf(spaceOf(LINES, ["lines"]), 0));
	expect(f.words("lines")).toBe("Nothing here yet.");
	await f.reset();
	const server = serverOf(spaceOf(LINES, ["lines"]));
	server.failed = ["places"];
	await f.start(server);
	expect(f.words("lines")).toContain("This part could not be read.");
	expect(f.words("lines")).not.toContain("Nothing");
	server.failed = [];
	await f.page.click(f.button("Try again"));
	await f.until(() => f.all('[data-el="line"]').length === 10, "the rows");
});

const bar = (el: Id) => f.in(el, '[role="progressbar"]');
test("progress is told as a share of its most, by name, and never runs over its place", async () => {
	const at = (query: string) => ({ $state: `/data/${query}/value` });
	const one = (props: object): El => ({
		type: "Progress",
		props: { ...props },
	});
	await f.start(
		serverOf(
			spaceOf({
				some: one({ label: "Walks", value: at("walks"), max: at("count") }),
				plain: one({ value: 40 }),
				over: one({ label: "Too far", value: 30, max: 20 }),
				nearly: one({ label: "Nearly", value: 999, max: 1000 }),
			}),
		),
	);
	expect(bar("some")?.getAttribute("aria-label")).toBe("Walks");
	expect(bar("some")?.getAttribute("aria-valuenow")).toBe("30");
	expect(f.words("some")).toBe("Walks30%");
	expect(f.words("plain")).toContain("40%");
	expect(bar("plain")?.getAttribute("aria-label")).toBe("Progress");
	expect(f.words("over")).toContain("150%");
	expect(bar("over")?.getAttribute("aria-valuenow")).toBe("100");
	expect(bar("over")?.getAttribute("aria-valuetext")).toBe("150%");
	expect(f.in("over", '[role="progressbar"] > i')?.style.width).toBe("100%");
	// What is not done is not called done.
	expect(f.words("nearly")).toContain("99%");
});

test("progress without a number, or without its most, tells none", async () => {
	const nothing = { $state: "/data/nothing/value" };
	const server = serverOf(
		spaceOf(
			{
				none: { type: "Progress", props: { label: "None", value: nothing } },
				endless: {
					type: "Progress",
					props: { label: "Endless", value: 3, max: nothing },
				},
			},
			undefined,
			{ nothing: { from: "place", pick: "max", of: "far" } },
		),
		0,
	);
	await f.start(server);
	for (const el of ["none", "endless"]) {
		expect(f.words(el)).toContain("—");
		expect(bar(el)?.hasAttribute("aria-valuenow")).toBe(false);
	}
});

test("a badge is its words in its tone, and nothing without words", async () => {
	await f.start(
		spaceOf({
			good: { type: "Badge", props: { text: "booked", tone: "good" } },
			bare: { type: "Badge", props: { text: { $state: "/ui/none" } } },
		}),
	);
	expect(f.words("good")).toBe("booked");
	expect(f.in("good", "[data-tone]")?.dataset.tone).toBe("good");
	expect(f.part("bare")?.childNodes.length).toBe(0);
});

test("a notice has its title, its words and its tone, and a divider is a rule", async () => {
	await f.start(
		spaceOf({
			told: {
				type: "Notice",
				props: { title: "Book first", text: "Two are open", tone: "warn" },
			},
			line: { type: "Divider", props: {} },
			bare: { type: "Notice", props: { text: "Just this" } },
		}),
	);
	const note = f.in("told", '[role="note"]');
	expect(note?.dataset.tone).toBe("warn");
	expect(note?.querySelector("b")?.textContent).toBe("Book first");
	expect(note?.textContent).toBe("Book firstTwo are open");
	expect(f.words("bare")).toBe("Just this");
	expect(f.in("line", "hr") !== null).toBe(true);
});

test("what a definition says is shown as text, never as markup", async () => {
	const evil = '<img src=x onerror="alert(1)"><b>bold</b>';
	const one = (type: El["type"], props: object, children?: Id[]): El => ({
		type,
		props: { ...props },
		...(children && { children }),
	});
	const at = "/ui/x";
	await f.start(
		spaceOf(
			{
				section: one("Section", { title: evil }, ["badge"]),
				badge: one("Badge", { text: evil }),
				notice: one("Notice", { title: evil, text: evil }),
				progress: one("Progress", { label: evil, value: 1 }),
				tabs: one("Tabs", { names: [evil, "other"] }, ["t1", "t2"]),
				t1: text(evil),
				t2: text("two"),
				fold: one("Fold", { title: evil, open: true }, ["t3"]),
				t3: text(evil),
				dialog: one("Dialog", { label: evil, title: evil }, ["t4"]),
				t4: text(evil),
				field: one("TextField", { label: evil, at, hint: evil }),
				number: one("NumberField", { label: evil, at: "/ui/n", unit: evil }),
				choice: one("Choice", { label: evil, at, choices: [evil, "b"] }),
				toggle: one("Toggle", { label: evil, at: "/ui/t" }),
			},
			[
				"section",
				"notice",
				"progress",
				"tabs",
				"fold",
				"dialog",
				"field",
				"number",
				"choice",
				"toggle",
			],
		),
	);
	await f.page.click(f.in("dialog", "button"));
	await f.until(() => f.find("dialog[open]"), "the dialog");
	expect(f.all("img").length).toBe(0);
	expect(f.all("b").map((one) => one.textContent)).not.toContain("bold");
	for (const el of ["section", "notice", "tabs", "fold", "dialog", "toggle"])
		expect(f.words(el)).toContain(evil);
});
