// The fields of a page: what is typed or chosen in them filters what the page has, at once, and is
// nobody's record. An answer that arrives changes nothing in them.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { El, Id, Where } from "../../../../src/space/types.ts";
import { uuid } from "../../space-fixture.ts";
import {
	addPlace,
	type PartsPage,
	partsPage,
	places,
	serverOf,
	spaceOf,
} from "./parts-fixture.tsx";

/** "Market" while it is being composed, and whole; escaped, since code holds no Chinese. */
const HALF = "\u5e02\u3114";
const WHOLE = "\u5e02\u5834";

let f: PartsPage;
beforeAll(async () => {
	f = await partsPage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const where: Where[] = [
	{ f: "name", op: "has", at: "/ui/word" },
	{ f: "far", op: "lte", at: "/ui/far" },
	{ f: "sort", op: "eq", at: "/ui/sort", any: "all" },
	{ f: "free", op: "eq", at: "/ui/free", any: false },
];
const FIELDS: Record<Id, El> = {
	word: { type: "TextField", props: { label: "Name has", at: "/ui/word" } },
	far: {
		type: "NumberField",
		props: {
			label: "At most",
			at: "/ui/far",
			min: 5,
			max: 60,
			step: 5,
			unit: "minutes",
		},
	},
	sort: {
		type: "Choice",
		props: {
			label: "Sort",
			at: "/ui/sort",
			choices: ["all", "food", "walk", "see"],
		},
	},
	free: { type: "Toggle", props: { label: "Free ones", at: "/ui/free" } },
};
const table = (more: object = {}): El => ({
	type: "Table",
	props: { queries: ["places"], columns: ["name"], where, ...more },
});
const start = () => f.start(spaceOf({ ...FIELDS, table: table() }));
const names = () =>
	f.all('[data-el="table"] tbody tr').map((row) => row.textContent);
const input = (el: Id) => f.in<HTMLInputElement>(el, "input");
const type = (el: Id, words: string) =>
	f.type(`[data-el="${el}"] input`, words);
const compose = (el: Id, kind: "start" | "end") =>
	f.page.act(() => {
		input(el)?.dispatchEvent(
			new CompositionEvent(`composition${kind}`, { bubbles: true }),
		);
	});
const leave = (el: Id) =>
	f.page.act(() => {
		input(el)?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
	});
const choose = async (el: Id, label: string) => {
	const found = f
		.all(`[data-el="${el}"] label`)
		.find((one) => one.textContent === label);
	await f.page.click(found?.querySelector("input") ?? null);
};
const toggle = () => f.in("free", '[role="switch"]');

test("words typed in a field leave only the rows that have them, in any case", async () => {
	await start();
	expect(names()).toHaveLength(10);
	await type("word", "market");
	expect(names()).toEqual(["Old market", "Night MARKET"]);
	await type("word", "");
	expect(names()).toHaveLength(10);
});

test("composed words stand while an answer arrives, and filter only once they are whole", async () => {
	await start();
	const field = input("word");
	field?.focus();
	await compose("word", "start");
	await type("word", HALF);
	expect(names()).toHaveLength(10);
	await f.arrives((server) =>
		addPlace(server, { name: WHOLE, sort: "food", far: 3 }),
	);
	await f.until(() => names().length === 11, "the new row");
	expect(field?.value).toBe(HALF);
	expect(input("word") === field).toBe(true);
	expect(document.activeElement === field).toBe(true);
	await type("word", WHOLE);
	expect(names()).toHaveLength(11);
	await compose("word", "end");
	expect(field?.value).toBe(WHOLE);
	expect(names()).toEqual([WHOLE]);
});

test("a number is taken as people type it, by its two buttons, and is brought within its bounds", async () => {
	await start();
	expect(input("far")?.value).toBe("");
	await type("far", "１０");
	expect(input("far")?.value).toBe("１０");
	expect(names()).toHaveLength(5);
	await f.page.click(f.button("5 minutes less"));
	expect(input("far")?.value).toBe("5");
	expect(names()).toEqual(["Tea house"]);
	const less = f.button("5 minutes less");
	expect(less.getAttribute("aria-disabled")).toBe("true");
	await f.page.click(less);
	expect(input("far")?.value).toBe("5");
	await f.page.click(f.button("5 minutes more"));
	expect(input("far")?.value).toBe("10");
	// On the way to 250 he passes 2 and 25: nothing is changed under his hands.
	await type("far", "2");
	expect(input("far")?.value).toBe("2");
	await type("far", "250");
	expect(input("far")?.value).toBe("250");
	await leave("far");
	expect(input("far")?.value).toBe("60");
	await type("far", "");
	expect(names()).toHaveLength(10);
});

test("the first press of an empty number begins at the bound it comes from", async () => {
	await start();
	await f.page.click(f.button("5 minutes less"));
	expect(input("far")?.value).toBe("60");
	await type("far", "");
	await f.page.click(f.button("5 minutes more"));
	expect(input("far")?.value).toBe("5");
});

test("what is no number is said once he leaves the field, stays as he typed it and filters nothing", async () => {
	await start();
	await type("far", "ten");
	expect(names()).toHaveLength(10);
	expect(f.words("far")).not.toContain("has to be a number");
	await leave("far");
	expect(f.words("far")).toContain("At most has to be a number.");
	expect(input("far")?.getAttribute("aria-invalid")).toBe("true");
	expect(input("far")?.value).toBe("ten");
	await type("far", "10");
	expect(f.words("far")).not.toContain("has to be a number");
	expect(names()).toHaveLength(5);
});

test("a choice filters, and the one for all is chosen before he chooses", async () => {
	await start();
	const on = () =>
		f
			.all('[data-el="sort"] input')
			.filter((one) => (one as HTMLInputElement).checked)
			.map((one) => one.closest("label")?.textContent);
	expect(on()).toEqual(["all"]);
	await choose("sort", "see");
	expect(on()).toEqual(["see"]);
	expect(names()).toEqual(["Museum", "Lighthouse", "Tower"]);
	await choose("sort", "all");
	expect(names()).toHaveLength(10);
});

test("a choice without one for all is given the way back", async () => {
	const { sort, ...others } = FIELDS;
	await f.start(
		spaceOf({
			...others,
			sort: {
				...(sort as El),
				props: { ...sort?.props, choices: ["food", "see"] },
			},
			table: table({ where: [{ f: "sort", op: "eq", at: "/ui/sort" }] }),
		}),
	);
	await choose("sort", "see");
	expect(names()).toHaveLength(3);
	await choose("sort", "All");
	expect(names()).toHaveLength(10);
});

test("many choices, or long ones, are a drop-down with its name", async () => {
	const choices = ["one", "two", "three", "four", "five", "six", "seven"];
	const long = ["a rather long word", "another rather long one"];
	const at = "/ui/any";
	await f.start(
		spaceOf({
			many: { type: "Choice", props: { label: "Which", at, choices } },
			long: { type: "Choice", props: { label: "Long", at, choices: long } },
		}),
	);
	const select = f.in<HTMLSelectElement>("many", "select");
	expect(f.part("many")?.querySelector("label")?.htmlFor).toBe(select?.id);
	expect(select?.textContent).toContain("four");
	expect(f.in("long", "select") !== null).toBe(true);
	await f.page.act(() => {
		if (!select) throw new Error("no drop-down");
		select.value = "three";
		select.dispatchEvent(new Event("change", { bubbles: true }));
	});
	expect(select?.value).toBe("three");
});

test("a toggle is a switch by its name, and a press anywhere on its line turns it", async () => {
	await start();
	expect(toggle()?.getAttribute("aria-checked")).toBe("false");
	expect(toggle()?.getAttribute("aria-label")).toBe("Free ones");
	await f.page.click(toggle());
	expect(toggle()?.getAttribute("aria-checked")).toBe("true");
	expect(names()).toHaveLength(6);
	expect(f.in("free", "label")?.getAttribute("for")).toBe(toggle()?.id);
	await f.page.click(toggle());
	expect(names()).toHaveLength(10);
});

test("a toggle whose other side is for all stands on that side", async () => {
	await f.start(
		spaceOf({
			free: FIELDS.free as El,
			table: table({
				where: [{ f: "free", op: "eq", at: "/ui/free", any: true }],
			}),
		}),
	);
	expect(toggle()?.getAttribute("aria-checked")).toBe("true");
	expect(names()).toHaveLength(10);
	await f.page.click(toggle());
	expect(names()).toHaveLength(4);
});

test("nothing of it is sent, kept on the device or counted as words not saved", async () => {
	await start();
	const asked = f.server.calls.length;
	await type("word", "a secret word");
	await type("far", "15");
	await choose("sort", "food");
	await f.page.click(toggle());
	expect(f.server.calls).toHaveLength(asked);
	expect(f.book.unsaved()).toBe(0);
	expect(f.book.space(uuid(1)).held()).toEqual([]);
	expect(JSON.stringify({ ...localStorage })).not.toContain("a secret word");
	expect(f.server.writes()).toEqual([]);
});

test("what stands in the fields outlasts an answer and another page of the Space", async () => {
	await start();
	await type("word", "o");
	await type("far", "12");
	const left = names();
	expect(left).not.toHaveLength(10);
	await f.arrives((server) => addPlace(server, { name: "Pool", far: 11 }));
	await f.until(() => names().length === left.length + 1, "the new row");
	expect(input("word")?.value).toBe("o");
	await f.page.click(f.button("Second page"));
	await f.page.click(f.button("First page"));
	expect(input("word")?.value).toBe("o");
	expect(input("far")?.value).toBe("12");
	expect(names()).toHaveLength(left.length + 1);
});

test("each filtered part says its own count and has a way back to all rows", async () => {
	const by = (at: `/ui/${string}`): Where[] => [{ f: "name", op: "has", at }];
	await f.start(
		serverOf(
			spaceOf(
				{
					...FIELDS,
					table: table(),
					list: {
						type: "List",
						props: {
							query: "places",
							text: "name",
							check: "free",
							where: by("/ui/word"),
						},
					},
					rows: {
						type: "Section",
						props: { title: "In rows" },
						repeat: { query: "places", where },
						children: ["row"],
					},
					row: {
						type: "Text",
						props: { text: { $state: "/data/places/row/name" } },
					},
				},
				["word", "far", "sort", "free", "table", "list", "rows"],
			),
		),
	);
	const count = (el: Id) => f.in(el, '[role="status"]')?.textContent;
	// A table and a list look as they always did until something is filtered.
	expect(count("table")).toBe("");
	expect(count("list")).toBe("");
	expect(count("rows")).toBe("10 entries");
	await type("word", "market");
	await type("far", "10");
	expect(count("table")).toBe("1 of 10 shown");
	expect(count("list")).toBe("2 of 10 shown");
	expect(count("rows")).toBe("1 of 10 shown");
	await type("word", "nowhere");
	for (const el of ["table", "list", "rows"]) {
		expect(f.words(el)).toContain("Nothing matches.");
		expect(count(el)).toBe("0 of 10 shown");
	}
	await f.page.click(f.button("Clear the filters", '[data-el="rows"]'));
	expect(input("word")?.value).toBe("");
	expect(input("far")?.value).toBe("");
	expect(names()).toHaveLength(10);
	// The button is gone, so the focus stands at the part it was in.
	expect(document.activeElement === f.part("rows")).toBe(true);
	expect(places.limit).toBe(100);
});

test("a number stands between its two buttons in one row", async () => {
	await start();
	const row = input("far")?.parentElement;
	if (!row) throw new Error("no field");
	expect(row.children).toHaveLength(3);
	expect(getComputedStyle(row).display).toBe("flex");
});
