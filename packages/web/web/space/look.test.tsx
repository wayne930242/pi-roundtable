// How the parts of a page stand: what the style sheets and the page do together where a screen showed
// that they did not. happy-dom lays nothing out, so where a size matters the test says it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { El, SpaceDef } from "../../src/space/types.ts";
import { ActionMenuHost } from "../components/action-menu.tsx";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
beforeAll(async () => {
	f = await spacePage();
});
const undone: (() => void)[] = [];
afterEach(async () => {
	await f.reset();
	for (const undo of undone.splice(0)) undo();
});
afterAll(() => f.close());

/** Gives every element that matches a measure of its own, until the test is over. */
function measured(
	name: string,
	selector: string,
	size: (el: Element) => number,
) {
	const proto = HTMLElement.prototype;
	const before = Object.getOwnPropertyDescriptor(proto, name);
	Object.defineProperty(proto, name, {
		configurable: true,
		get(this: HTMLElement) {
			return this.matches(selector) ? size(this) : 0;
		},
	});
	undone.push(() => {
		Reflect.deleteProperty(proto, name);
		if (before) Object.defineProperty(proto, name, before);
	});
}

const walks = (els: Record<string, El>): SpaceDef => ({
	v: 1,
	kinds: [
		{
			id: "walk",
			name: "Walk",
			show: "{km}",
			fields: [
				{ id: "km", name: "Distance", type: "number", min: 0, max: 100 },
				{ id: "note", name: "Note", type: "text", optional: true },
			],
		},
	],
	queries: { walks: { from: "walk", pick: "rows", order: "old" } },
	pages: [{ id: "one", name: "Walks", main: Object.keys(els), side: [], els }],
});
const chart: El = { type: "Chart", props: { form: "bars", query: "walks" } };
const form: El = { type: "Entry", props: { kinds: ["walk"] } };
const table: El = {
	type: "Table",
	props: { queries: ["walks"], columns: ["when", "text", "note"] },
};
const LONG = "Along the river, over the old bridge and back through the woods. "
	.repeat(4)
	.trim();
let made = 800;
function walked(server: SpaceServer, km: number, note: string): void {
	made += 1;
	server.space().records.push({
		id: uuid(made),
		kind: "walk",
		at: new Date(Date.UTC(2026, 0, 2, 0, made)).toISOString(),
		vals: { km, note },
		version: 1,
	});
}
async function start(els: Record<string, El>, more = {}): Promise<SpaceServer> {
	const server = spaceServer([{ def: walks(els), empty: true, more }]);
	walked(server, 3, LONG);
	walked(server, 5, "Rain");
	await f.open(server);
	await f.show(uuid(1), <ActionMenuHost />);
	return server;
}
const notes = () => [
	...f.page.container.querySelectorAll<HTMLElement>(".space-note"),
];
const notice = () => f.find(".toaster")?.textContent ?? "";
const add = async (km: string) => {
	await f.type('[data-el="form"] [name="km"]', km);
	await f.page.click(f.button("Save it"));
	await f.until(() => notice().includes(`Recorded ${km}`), "recorded");
};

test("few bars stand each in the middle of its place, above its day, and no wider than a finger", async () => {
	await start({ chart });
	const bars = f.find(".space-bars");
	expect(bars?.children).toHaveLength(2);
	const [bar] = bars?.children ?? [];
	if (!bars || !bar) throw new Error("no bars");
	expect(getComputedStyle(bar).maxWidth).toBe("48px");
	expect(getComputedStyle(bars).justifyContent).toBe("space-around");
});

test("only the newest notice with an undo stands, and what the one before told of can still be changed", async () => {
	const server = await start({ form, table });
	const undos = () =>
		[...(f.find(".toaster")?.querySelectorAll("button") ?? [])].filter(
			(one) => one.textContent === "Undo",
		);
	await add("7");
	await add("8");
	expect(undos()).toHaveLength(1);
	expect(notice()).not.toContain("Recorded 7");
	await f.page.click(undos()[0] ?? null);
	await f.until(() => server.space().records.at(-1)?.gone, "taken back");
	const before = server.space().records.at(-2);
	expect(before).toMatchObject({ vals: { km: 7 } });
	expect(before?.gone).toBeUndefined();
	expect(f.button("Change 7,", '[data-el="table"]')).toBeDefined();
});

test("a question about what became of a press stands beside a newer undo", async () => {
	const server = await start({ form });
	await add("7");
	server.lose = 1;
	await f.page.click(f.button("Undo", ".toaster"));
	await f.until(() => notice().includes("Not sure"), "the doubt");
	await add("8");
	expect(notice()).toContain("Not sure");
});

test("a line of several rows has the room above and below that a line of one has", async () => {
	await start({ table });
	const paddings = (column: string) =>
		[...f.page.container.querySelectorAll("td")]
			.filter((cell) => cell.dataset.column === column)
			.map((cell) => {
				const { paddingTop, paddingBottom } = getComputedStyle(cell);
				return [paddingTop, paddingBottom];
			});
	expect(paddings("note")).toEqual([
		["10px", "10px"],
		["10px", "10px"],
	]);
	// A value stands in one row, and its button has the height of a finger already.
	expect(paddings("text")[0]).toEqual(["0px", "0px"]);
});

test("the whole of a long note stands in the sheet of its record, and a short one in one line", async () => {
	await start({ table });
	expect(notes().map((one) => one.closest("button"))).toEqual([null, null]);
	const field = () => f.find<HTMLTextAreaElement>('dialog[open] [name="note"]');
	await f.page.click(f.button("Change 3,"));
	expect(field()?.tagName).toBe("TEXTAREA");
	expect(field()?.value).toBe(LONG);
	await f.page.click(f.button("Close", "dialog[open]"));
	await f.until(() => !f.find("dialog[open]"), "closed");
	await f.page.click(f.button("Change 5,"));
	expect(field()?.tagName).toBe("INPUT");
});

test("who has no sheet presses a note that is cut to see all of it, and presses again to fold it", async () => {
	measured("clientHeight", ".space-note", () => 72);
	measured("scrollHeight", ".space-note", ({ textContent }) =>
		(textContent ?? "").length > 40 ? 300 : 72,
	);
	await start({ table }, { by: "Ada" });
	const [long, short] = notes();
	expect(short?.closest("button")).toBeNull();
	const press = long?.closest("button") ?? null;
	expect(press?.getAttribute("aria-expanded")).toBe("false");
	expect(long?.hasAttribute("data-open")).toBe(false);
	await f.page.click(press);
	expect(notes()[0]?.hasAttribute("data-open")).toBe(true);
	expect(notes()[0]?.textContent).toBe(LONG);
	expect(f.find("dialog[open]")).toBeNull();
	await f.page.click(notes()[0]?.closest("button") ?? null);
	expect(notes()[0]?.hasAttribute("data-open")).toBe(false);
});

test("the menu of a Space ends under the end of its button, and not over the Helper beside it", async () => {
	await start({ form });
	window.innerWidth = 1280;
	measured("offsetWidth", ".action-popover", () => 206);
	const more = f.button("More", ".space-head");
	more.getBoundingClientRect = () => new DOMRect(816, 17, 44, 44);
	await f.page.click(more);
	const menu = f.find(".action-popover");
	expect(menu?.style.left).toBe(`${860 - 206}px`);
	expect(menu?.style.top).toBe("61px");
});
