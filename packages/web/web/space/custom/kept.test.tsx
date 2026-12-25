// What stays when a part is gone: its words, on the device and in view; and what a freeze leaves.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { serverOf, spaceOf } from "../parts/extra/parts-fixture.tsx";
import { uuid } from "../space-fixture.ts";
import {
	type CustomPage,
	counted,
	custom,
	customPage,
	mapped,
} from "./custom-fixture.tsx";
import { LOADS, Loads } from "./loads.ts";

let f: CustomPage;
beforeAll(async () => {
	f = await customPage();
});
afterEach(() => f.restart());
afterAll(() => f.leave());

const start = async (def = mapped()) => {
	await f.start(def);
	await f.until(() => f.hosted.length, "the part");
	return f.ready();
};
const keep = (text: string) => f.page.act(() => f.last().options.onKeep(text));
/** `stood`: the page stood still, and never got to say good-bye. */
const reload = async (def = mapped(), stood = false) => {
	if (!stood) window.dispatchEvent(new Event("pagehide"));
	f.loaded();
	await f.open(serverOf(def));
	await f.show();
};

test("kept words outlast the page, count as not saved, and go once the part lets them go", async () => {
	expect((await start()).kept).toBeUndefined();
	await keep("half a sentence");
	expect(f.book.unsaved()).toBe(1);
	await reload();
	await f.until(() => f.hosted.length === 2, "the part");
	expect((await f.ready()).kept).toBe("half a sentence");
	await keep("");
	expect(f.book.unsaved()).toBe(0);
	await reload();
	await f.until(() => f.hosted.length === 3, "the part");
	expect((await f.ready()).kept).toBeUndefined();
});

for (const change of ["reads", "query", "fields"])
	test(`different ${change} under the same id leaves the words above the page`, async () => {
		await start();
		await keep("draft before the change");
		const next = structuredClone(
			mapped(change === "reads" ? { reads: [] } : {}),
		);
		if (change === "query") next.queries.places!.limit = 1;
		if (change === "fields")
			next.kinds.find((k) => k.id === "place")!.fields[0]!.name = "Other";
		await reload(next);
		await f.until(() => f.hosted.length === 2, "part");
		expect((await f.ready()).kept).toBeUndefined();
		expect(f.find(".space-left")?.textContent).toContain(
			"draft before the change",
		);
		await keep("another draft");
		await reload();
		await f.until(() => f.hosted.length === 3, "old version");
		expect((await f.ready()).kept).toBe("draft before the change");
		expect(f.find(".space-left")?.textContent).toContain("another draft");
	});

test("words of a part that a new version took away stand above the page until he lets them go", async () => {
	await start();
	await keep("half a sentence");
	await reload(spaceOf({ count: counted }));
	const left = () => f.find(".space-left")?.textContent ?? "";
	expect(left()).toContain("half a sentence");
	await f.page.click(f.button("Throw away", ".space-left"));
	expect(left()).toBe("");
	expect(f.book.unsaved()).toBe(0);
});

test("words from two pages are both kept: one goes into the part, the other stands beside it", async () => {
	await start();
	await keep("from here");
	const [key = ""] = Object.keys(localStorage).filter((key) =>
		key.includes("/kept/"),
	);
	localStorage.setItem(`${key}:other`, JSON.stringify({ text: "from there" }));
	await reload();
	await f.until(() => f.hosted.length === 2, "the part");
	expect((await f.ready()).kept).toBe("from here");
	await keep("from here, and on");
	expect(f.find(".space-left")?.textContent).toContain("from there");
	await reload();
	expect(f.find(".space-left")?.textContent).toContain("from there");
});

test("after a freeze the Space opens without its parts, each comes back by a press, and a quiet one stays", async () => {
	const both = spaceOf({
		map: custom(),
		more: custom({ title: "More" }),
		count: counted,
	});
	await start(both);
	// Nothing was quiet for long.
	expect(sessionStorage.getItem(LOADS)).toBe(
		JSON.stringify({ [uuid(1)]: ["map", "more"] }),
	);
	const before = f.hosted.length;
	await reload(both, true);
	await f.settle(20);
	expect(f.hosted).toHaveLength(before);
	expect(f.frame()).toBeNull();
	expect(f.words("map")).toContain("stood still");
	expect(f.words("count")).toContain("10");
	expect(f.height()).toBe("min-height:320px;");
	await f.page.click(f.button("Show this part", '[data-el="more"]'));
	await f.until(() => f.hosted.length > before, "the one he asked for");
	expect(f.hosted).toHaveLength(before + 1);
	expect(f.last().attributes.title).toBe("More");
	expect(f.in("map", "iframe")).toBeNull();
});

test("the note stands while a part loads, goes once it was quiet, and stays when the page stood still", () => {
	const kept = new Map<string, string>();
	const storage = {
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
		removeItem: (key: string) => void kept.delete(key),
	};
	let now = 0;
	const beat = (loads: Loads, ms: number) => {
		now += ms;
		loads.beat();
	};
	const fresh = () => new Loads(storage, () => now);

	const calm = fresh();
	calm.begin("s", "map");
	expect(kept.size).toBe(1);
	expect(fresh().stood("s", "map")).toBe(true);
	calm.opened("s", "map");
	for (const _ of [1, 2, 3]) beat(calm, 1000);
	expect(kept.size).toBe(1);
	for (const _ of [1, 2]) beat(calm, 1000);
	expect(kept.size).toBe(0);
	calm.close();

	// A page that stands still for a while begins to count anew, and leaving it then keeps the note.
	const slow = fresh();
	slow.begin("s", "map");
	slow.opened("s", "map");
	for (const ms of [1000, 1000, 1000, 9000, 1000]) beat(slow, ms);
	expect(kept.size).toBe(1);
	now += 9000;
	slow.left();
	expect(kept.size).toBe(1);
	slow.close();

	// So the next page has all parts of that Space put away, also one that was not noted, and no other.
	const next = fresh();
	expect(next.stood("s", "other")).toBe(true);
	expect(next.stood("t", "map")).toBe(false);
	next.begin("s", "map");
	next.opened("s", "map");
	// Leaving before it was quiet proves nothing.
	next.gone("s", "map");
	expect(next.stood("s", "map")).toBe(true);
	next.begin("s", "map");
	next.opened("s", "map");
	for (const _ of [1, 2, 3, 4, 5]) beat(next, 1000);
	expect(next.stood("s", "map")).toBe(false);
	expect(next.stood("s", "other")).toBe(true);
	expect(kept.size).toBe(0);
	next.close();

	// Going on to another page at once is no freeze.
	const quick = fresh();
	quick.begin("s", "map");
	now += 200;
	quick.left();
	expect(kept.size).toBe(0);
	quick.close();
});
