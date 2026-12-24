// Every page of the example, empty and with samples, as a person reads it; and what stays on the page
// when something cannot be read.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { health } from "../../src/space/example/health.ts";
import { reading } from "../../src/space/fixtures/defs/every-part.ts";
import type { SpaceDef } from "../../src/space/types.ts";
import { locale } from "../lib/messages.ts";
import { spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const part = (id: string) => f.find(`[data-el="${id}"]`);
const words = (id: string) => part(id)?.textContent ?? "";

for (const empty of [false, true])
	for (const { id, name, main, side } of health.pages)
		test(`the page ${id} draws every part ${empty ? "with nothing recorded" : "with samples"}`, async () => {
			await f.open(spaceServer([{ empty }]));
			await f.show();
			if (id !== health.pages[0]?.id) await f.page.click(f.button(name));
			expect(f.find('[role="tab"][aria-selected="true"]')?.textContent).toBe(
				name,
			);
			for (const el of [...main, ...side]) {
				expect({ el, words: words(el).length > 0 }).toEqual({
					el,
					words: true,
				});
				expect(part(el)?.querySelector("[data-broken]") ?? null).toBeNull();
			}
			expect(f.text()).not.toMatch(/undefined|NaN|null|\$\{|\[object/);
		});

test("a page of parts drawn later loses nothing beside them and says so in their place", async () => {
	await f.open(spaceServer([{ def: reading, empty: true }]));
	await f.show();
	expect(words("table")).toContain("Nothing recorded yet");
	expect(words("list")).toContain("To read");
	expect(f.find("[data-broken]")).toBeNull();
});

test("the leading number, the small ones and their units stand as the host told them", async () => {
	await f.open(spaceServer());
	await f.show();
	expect(words("nums")).toMatch(/\d h/);
	expect(words("nums")).toContain("毫秒");
	expect(words("nums")).toContain("1/31 07:12");
	await f.reset();
	await f.open(spaceServer([{ empty: true }]));
	await f.show();
	expect(words("nums")).toContain("—");
});

test("a chart is read with the arrow keys, and tells what lies over its limit in words", async () => {
	await f.open(spaceServer());
	await f.show();
	await f.page.click(f.button("血壓"));
	const plot = part("bp_chart")?.querySelector('[role="slider"]') ?? null;
	const last = plot?.getAttribute("aria-valuetext") ?? "";
	expect(last).toContain("1/31");
	await f.key(plot, "ArrowLeft");
	const before = plot?.getAttribute("aria-valuetext") ?? "";
	expect(before).toContain("1/30");
	await f.key(plot, "ArrowLeft");
	expect(plot?.getAttribute("aria-valuetext")).toContain("over the limit");
	expect(words("bp_chart")).toContain("135/85");
});

test("a week names its weekdays, and today by its name", async () => {
	const server = spaceServer();
	const now = new Date();
	server.until = now;
	await f.open(server);
	await f.show();
	const under = (el: string) =>
		[...(part(el)?.querySelectorAll(".space-days span") ?? [])].map(
			(label) => label.textContent,
		);
	const weekday = new Intl.DateTimeFormat(locale(), {
		weekday: "short",
		timeZone: "UTC",
	});
	expect(under("sleep_week")).toEqual([
		...[6, 5, 4, 3, 2, 1].map((back) =>
			weekday.format(now.getTime() - back * 86_400_000),
		),
		"Today",
	]);
	expect(part("sleep_week")?.querySelector("header p")?.textContent).toMatch(
		/^Today /,
	);
	await f.page.click(f.button("趨勢"));
	const [first, , last] = under("sleep");
	expect(first).toMatch(/^(\d+\/)?\d+\/\d+$/);
	expect(last).toBe("Today");
});

test("a week of long ago keeps its dates", async () => {
	const server = spaceServer();
	server.until = new Date("2025-11-20T08:00:00Z");
	await f.open(server);
	await f.show();
	expect(words("sleep_week")).toContain("11/14");
	expect(words("sleep_week")).not.toContain("Today");
});

test("the day looked at stays the same day in another range, and is let go where it is not shown", async () => {
	await f.open(spaceServer());
	await f.show();
	await f.page.click(f.button("趨勢"));
	const plot = () => part("hrv")?.querySelector('[role="slider"]') ?? null;
	const told = () => plot()?.getAttribute("aria-valuetext") ?? "";
	const days = async (at: number, count: number) => {
		await f.page.click(part("hrv")?.querySelectorAll("input")[at] ?? null);
		await f.until(
			() => plot()?.getAttribute("aria-valuemax") === `${count}`,
			"the days",
		);
	};
	await f.key(plot(), "ArrowLeft");
	await f.key(plot(), "ArrowLeft");
	const day = told();
	expect(day).toContain("1/29");
	await days(1, 30);
	expect(told()).toBe(day);
	expect(part("hrv")?.querySelector(".space-cursor")).not.toBeNull();
	await f.key(plot(), "Home");
	expect(told()).toContain("1/2 ");
	await days(0, 14);
	expect(told()).toContain("1/31");
	expect(part("hrv")?.querySelector(".space-cursor")).toBeNull();
});

test("two numbers of one unit that are told as a pair are asked for as one", async () => {
	await f.open(spaceServer());
	await f.show();
	const pair = part("entry")?.querySelector(".space-figures");
	const [one, two] = pair?.querySelectorAll("label") ?? [];
	expect(one?.textContent).toBe("收縮壓");
	expect(two?.textContent).toBe("舒張壓");
	expect(pair?.textContent).toBe("收縮壓/舒張壓毫米汞柱");
	for (const input of pair?.querySelectorAll("input") ?? []) {
		const [unit] = input.getAttribute("aria-describedby")?.split(" ") ?? [];
		expect(f.find(`[id="${unit}"]`)?.textContent).toBe("毫米汞柱");
	}
	// Another kind keeps its unit at its name.
	await f.page.click(part("entry")?.querySelectorAll("input")[1] ?? null);
	expect(part("entry")?.querySelector(".space-field label")?.textContent).toBe(
		"體重 公斤",
	);
});

test("a field that may stay empty is named with its unit first", async () => {
	const def = structuredClone(reading);
	def.kinds[0]?.fields.splice(0, 1);
	const [now] = def.pages;
	if (!now) throw new Error("no page");
	now.side = ["left"];
	now.els.left = { type: "Entry", props: { kinds: ["book"] } };
	await f.open(spaceServer([{ def }]));
	await f.show();
	const labels = [...(part("left")?.querySelectorAll("label") ?? [])];
	expect(labels.map((label) => label.textContent)).toContain(
		"Time spent minutes, optional",
	);
});

test("a cell of numbers is marked as one that never wraps, and one of words is not", async () => {
	await f.open(spaceServer());
	await f.show();
	await f.page.click(f.button("紀錄"));
	const row = part("all")?.querySelector("tbody tr");
	expect(
		[...(row?.children ?? [])].map((cell) => [
			cell.getAttribute("data-column"),
			cell.hasAttribute("data-whole"),
		]),
	).toEqual([
		["when", true],
		["kind", false],
		["text", true],
		["note", false],
	]);
	await f.reset();
	await f.open(spaceServer([{ def: reading }]));
	await f.show();
	expect(
		part("table")
			?.querySelector('tbody [data-column="title"]')
			?.hasAttribute("data-whole"),
	).toBe(false);
});

test("another number of days answers the tap at once, and the old bars stay until the new ones are here", async () => {
	const server = spaceServer();
	await f.open(server);
	await f.show();
	await f.page.click(f.button("趨勢"));
	const bars = () => part("sleep")?.querySelectorAll(".space-bars i").length;
	const drawn = bars();
	let go = () => {};
	server.hold = new Promise((resolve) => {
		go = resolve;
	});
	const month = [
		...(part("sleep")?.querySelectorAll<HTMLInputElement>("input") ?? []),
	].at(1);
	await f.page.click(month ?? null);
	expect(month?.checked).toBe(true);
	expect(bars()).toBe(drawn);
	server.hold = undefined;
	go();
	await f.settle(5);
	expect(server.calls.at(-1)?.path).toBe(
		`spaces/${uuid(1)}/data?q=sleep_n&days=30`,
	);
});

test("a chart goes back to the page's own numbers when a new version offers no other days", async () => {
	const server = spaceServer();
	await f.open(server);
	await f.show();
	await f.page.click(f.button("趨勢"));
	const bars = () => part("sleep")?.querySelectorAll(".space-bars i").length;
	const month = part("sleep")?.querySelectorAll("input")[1];
	await f.page.click(month ?? null);
	await f.until(() => bars() === 30, "a month");
	const kept = server.space();
	const def = structuredClone(health);
	const chart = def.pages.find(({ id }) => id === "trend")?.els.sleep;
	delete chart?.props.ranges;
	kept.view = { ...kept.view, version: 2, rev: 5, def };
	await f.page.act(() => f.book.changed([uuid(1)]));
	await f.until(
		() => !part("sleep")?.querySelector("input"),
		"the new version",
	);
	await f.until(() => bars() === 14, "the page's own days");
});

test("several queries of a table give a filter, and all of them stand together first", async () => {
	await f.open(spaceServer());
	await f.show();
	await f.page.click(f.button("紀錄"));
	const kinds = () =>
		new Set(
			[...(part("all")?.querySelectorAll("tbody tr") ?? [])].map(
				(row) => row.children[1]?.textContent,
			),
		);
	expect(kinds()).toEqual(new Set(["血壓", "體重"]));
	const only = [
		...(part("all")?.querySelectorAll<HTMLInputElement>("input") ?? []),
	].at(2);
	await f.page.click(only ?? null);
	expect(kinds()).toEqual(new Set(["體重"]));
	expect(words("all")).not.toContain("偏高");
});

test("what no one can press yet is off, and never says it worked", async () => {
	await f.open(spaceServer());
	await f.show();
	for (const el of ["ask_health", "recovery"])
		for (const one of part(el)?.querySelectorAll("button") ?? [])
			expect({ el, off: one.disabled }).toEqual({ el, off: true });
	expect(words("ask_health")).toContain("Nurse");
	expect(words("recovery")).toContain("Daily recovery");
	expect(words("recovery")).toContain("2/1 09:30");
	// No place of the Builder's is a dead button.
	expect(f.text()).not.toMatch(/Adjust|New Space/);
});

test("a schedule and a knight that are gone are told in their own place", async () => {
	await f.open(
		spaceServer([
			{
				more: {
					schedules: { "daily-recovery": null },
					knights: { health: null },
				},
			},
		]),
	);
	await f.show();
	expect(words("recovery")).toContain("This schedule is gone");
	expect(words("ask_health")).toContain("This knight is gone");
	expect(words("nums")).toMatch(/\d h/);
});

test("a query that cannot be read is told in its part alone", async () => {
	const server = spaceServer();
	server.failed = ["sleep_7"];
	await f.open(server);
	await f.show();
	expect(words("sleep_week")).toContain("could not be read");
	expect(words("nums")).toMatch(/\d h/);
	server.failed = [];
	await f.page.click(f.button("Try again", '[data-el="sleep_week"]'));
	await f.settle(5);
	expect(words("sleep_week")).not.toContain("could not be read");
});

test("out of reach, the last page read stays and says from when it is; without one there is a way to try again", async () => {
	const server = spaceServer();
	await f.open(server);
	await f.show();
	server.down = true;
	await f.page.act(() => f.book.again());
	await f.until(() => f.text().includes("Out of reach"), "the notice");
	expect(words("nums")).toMatch(/\d h/);
	server.down = false;
	await f.page.act(() => f.book.again());
	await f.until(() => !f.text().includes("Out of reach"), "back again");
	await f.reset();
	const other = spaceServer();
	other.down = true;
	await f.open(other);
	await f.show();
	expect(f.text()).toContain("could not be read");
	other.down = false;
	await f.page.click(f.button("Try again"));
	await f.until(() => part("nums"), "the page");
});

test("a new version replaces the page part by part, and an older answer never does", async () => {
	const server = spaceServer();
	await f.open(server);
	await f.show();
	const entry = part("entry");
	const kept = server.space();
	const today = health.pages[0];
	if (!today) throw new Error("no page");
	const { sleep_week: _dropped, ...els } = today.els;
	const def: SpaceDef = {
		...health,
		pages: [{ ...today, main: ["nums"], els }],
	};
	const old = kept.view;
	kept.view = { ...old, version: 2, rev: 5, def: def };
	await f.page.act(() => f.book.changed([uuid(1)]));
	await f.until(() => !part("sleep_week"), "the new version");
	expect(part("entry") === entry).toBe(true);
	kept.view = old;
	await f.page.act(() => f.book.changed([uuid(1)]));
	await f.settle(200);
	expect(part("sleep_week")).toBeNull();
});

test("a Space that is gone clears what it showed", async () => {
	const server = spaceServer([{ more: { by: "Ada" } }]);
	await f.open(server);
	await f.show();
	expect(words("nums")).toMatch(/\d h/);
	server.spaces.clear();
	await f.page.act(() => f.book.changed([uuid(1)]));
	await f.until(() => f.text().includes("not shared with you"), "the notice");
	expect(part("nums")).toBeNull();
});

test("the shelf shows each Space by its own data, and the first time says what a Space is", async () => {
	const server = spaceServer([
		{ name: "Health" },
		{ name: "Reading", more: { by: "Ada", cloth: "wine" } },
		{ name: "Old", more: { archivedAt: "2026-01-01T00:00:00Z" } },
	]);
	await f.open(server);
	await f.show(null);
	const books = [...f.page.container.querySelectorAll(".space-book")];
	expect(books).toHaveLength(2);
	expect(books[0]?.textContent).toContain("6 h 48 min");
	expect(books[0]?.textContent).toContain("Only you see it");
	expect(books[0]?.getAttribute("href")).toContain(`space/${uuid(1)}`);
	expect(books[1]?.textContent).toContain("Shared by Ada");
	expect(f.text()).toContain("1 archived");
	await f.reset();
	await f.open(spaceServer([]));
	await f.show(null);
	expect(f.text()).toContain("No Spaces yet");
	expect(f.page.container.querySelectorAll("button")).toHaveLength(0);
});
