// Two pages of one login of which one has not heard of the other: he saves the words he sees, and
// what was saved on one page is not saved again on the other unless he saw that it was.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { signInForNotes } from "../lib/pocket-device.ts";
import { SpacesBook } from "./book.ts";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
let server: SpaceServer;
const open: SpacesBook[] = [];
beforeAll(async () => {
	f = await spacePage();
});
afterEach(async () => {
	for (const book of open.splice(0)) book.close();
	await f.reset();
});
afterAll(() => f.close());

const start = async () => {
	server = spaceServer();
	await f.open(server);
	f.book.close();
	signInForNotes("owner");
};
/** A page that hears of another one only when `book.follow` is called. */
const tab = async () => {
	const book = new SpacesBook({ owner: "owner" });
	open.push(book);
	const space = book.space(uuid(1));
	await space.load();
	const [first] = server.space().records;
	if (!first) throw new Error("no record");
	const row = { ...first, value: null, text: "", when: "" };
	return {
		book,
		space,
		entry: space.words("entry"),
		sheet: space.correction(first.id).open(row),
	};
};
type Tab = Awaited<ReturnType<typeof tab>>;
const count = () => server.space().records.length;
const pressure = ({ entry }: Tab, sys: string, dia: string) => {
	entry.write("bp", "sys", sys);
	entry.write("bp", "dia", dia);
};
const requests = () =>
	new Set(server.writes().map(({ body }) => body.requestId)).size;
/** What the pages of this login keep of his words on the device: neither times nor marks. */
const keptWords = () =>
	Object.keys({ ...localStorage }).filter((key) =>
		/^rt-space:.+\/(words|changes)\//.test(key),
	);
const SAVED =
	"An entry was saved here from another page. Look before you save.";

test("what he types on a page that has not heard of the other one's words takes nothing from them", async () => {
	await start();
	const a = await tab();
	a.entry.write("bp", "sys", "121");
	a.sheet.write("note", "one");
	const b = await tab();
	a.entry.write("bp", "note", "ten minutes of writing");
	a.sheet.write("note", "one and a long thought");
	b.entry.write("bp", "note", "x");
	b.sheet.write("note", "y");
	expect(b.entry.typed("bp")).toEqual({ sys: "121", note: "x" });
	expect(b.sheet.typed).toEqual({ note: "y" });
	a.book.close();
	b.book.close();
	const { entry, sheet } = await tab();
	const all = JSON.stringify([
		entry.typed("bp"),
		entry.beside,
		sheet.typed,
		sheet.beside,
	]);
	for (const words of ["ten minutes of writing", "x", "a long thought", "y"])
		expect(all).toContain(words);
});

test("a form saves what he sees: when that has changed he is shown it, and nothing is saved", async () => {
	await start();
	const a = await tab();
	pressure(a, "121", "78");
	const b = await tab();
	pressure(a, "147", "91");
	a.book.close();
	const before = count();
	expect(b.entry.typed("bp")).toEqual({ sys: "121", dia: "78" });
	expect(await b.entry.save("bp")).toBeUndefined();
	expect(count()).toBe(before);
	expect(b.entry.typed("bp")).toEqual({ sys: "147", dia: "91" });
	expect(b.entry.said).toBe(
		"This was changed on another page. Look at it, then save it.",
	);
	expect((await b.entry.save("bp"))?.vals).toMatchObject({ sys: 147, dia: 91 });
	expect(count()).toBe(before + 1);
});

test("so does the sheet of a record", async () => {
	await start();
	const a = await tab();
	a.sheet.write("note", "one");
	const b = await tab();
	a.sheet.write("note", "two");
	a.book.close();
	expect(await b.sheet.save()).toBe(false);
	expect(server.writes()).toEqual([]);
	expect(b.sheet.typed).toEqual({ note: "two" });
	expect(b.sheet.said).toBeTruthy();
	expect(await b.sheet.save()).toBe(true);
	expect(server.writes()).toHaveLength(1);
});

for (const [how, heard] of [
	["has heard", true],
	["has not heard", false],
] as const)
	test(`one entry on two pages is one record, also when the other page ${how} that it was saved`, async () => {
		await start();
		const a = await tab();
		pressure(a, "121", "78");
		a.sheet.write("note", "one");
		const b = await tab();
		// He touched them on both pages.
		pressure(b, "121", "78");
		b.sheet.write("note", "one");
		const before = count();
		expect(await b.entry.save("bp")).toBeTruthy();
		expect(await b.sheet.save()).toBe(true);
		const writes = server.writes().length;
		if (heard) {
			a.book.follow();
			expect(a.entry.said).toBe(SAVED);
			expect(a.entry.typed("bp")).toEqual({});
			expect(a.sheet.typed).toEqual({});
		}
		expect(await a.entry.save("bp")).toBeUndefined();
		await a.sheet.save();
		expect(server.writes()).toHaveLength(writes);
		expect(count()).toBe(before + 1);
		expect(a.entry.typed("bp")).toEqual({});
		expect(keptWords()).toEqual([]);
		// The same numbers again are another entry, once he types them after that.
		pressure(a, "121", "78");
		expect(await a.entry.save("bp")).toBeTruthy();
		expect(count()).toBe(before + 2);
	});

test("words that are not those that were saved stay on their page", async () => {
	await start();
	const a = await tab();
	pressure(a, "121", "78");
	const b = await tab();
	b.entry.write("bp", "note", "after the walk");
	a.entry.write("kg", "note", "another kind");
	await a.entry.save("bp");
	b.book.follow();
	expect(b.entry.typed("bp")).toEqual({
		sys: "121",
		dia: "78",
		note: "after the walk",
	});
	expect(b.entry.said).toBe(SAVED);
	b.book.close();
	a.book.close();
	const { entry } = await tab();
	expect(entry.typed("bp").note).toBe("after the walk");
	expect(entry.typed("kg").note).toBe("another kind");
});

test("what a closed page kept does not come back once the other one saved it", async () => {
	await start();
	const a = await tab();
	const b = await tab();
	for (const one of [a, b]) {
		pressure(one, "121", "78");
		one.sheet.write("note", "one");
	}
	a.book.close();
	await b.entry.save("bp");
	await b.sheet.save();
	b.book.close();
	const { book, entry, sheet } = await tab();
	expect([entry.typed("bp"), sheet.typed]).toEqual([{}, {}]);
	expect(book.unsaved()).toBe(0);
});

const BEFORE =
	"The same went out from another page, and it is not sure whether it was saved. If this is another entry, save it again.";

test("an entry whose answer was lost on one page is shown on the other before anything is saved, and asked for once", async () => {
	await start();
	const [a, b] = [await tab(), await tab()];
	pressure(a, "121", "78");
	pressure(b, "121", "78");
	const before = count();
	server.lose = 1;
	expect(await a.entry.save("bp")).toBeUndefined();
	expect(a.entry.doubt).toBeDefined();
	expect(await b.entry.save("bp")).toBeUndefined();
	expect(b.entry.said).toBe(BEFORE);
	const [left] = b.entry.beside;
	if (!left) throw new Error("it is not shown");
	expect(left.doubt).toEqual(a.entry.doubt);
	expect(await b.entry.askBeside(left)).toBeTruthy();
	expect(count()).toBe(before + 1);
	expect(requests()).toBe(1);
	a.book.follow();
	expect(a.entry.doubt).toBeUndefined();
	expect(a.entry.typed("bp")).toEqual({});
});

for (const [how, arrived] of [
	["had arrived", 1],
	["had not arrived", 0],
] as const)
	test(`the same numbers three times are three records beside one that a closed page left in doubt and that ${how}`, async () => {
		await start();
		const [a, b, c] = [await tab(), await tab(), await tab()];
		const first = count();
		pressure(a, "121", "78");
		server.lose = arrived;
		server.down = !arrived;
		await a.entry.save("bp");
		server.down = false;
		a.book.close();
		const before = count();
		expect(before).toBe(first + arrived);
		pressure(b, "121", "78");
		expect(await b.entry.save("bp")).toBeUndefined();
		expect(count()).toBe(before);
		// He is shown it as what it is, with both ways out, and what he typed is still his.
		const [left] = b.entry.beside;
		if (!left?.doubt) throw new Error("it is not shown");
		expect(b.space.left()).toMatchObject([{ ask: expect.any(Function) }]);
		expect(b.entry.typed("bp")).toEqual({ sys: "121", dia: "78" });
		const times = new Set([left.doubt.at]);
		for (const n of [1, 2, 3]) {
			await Bun.sleep(2);
			pressure(b, "121", "78");
			const saved = await b.entry.save("bp");
			expect(count()).toBe(before + n);
			times.add(saved?.at);
		}
		expect(times.size).toBe(4);
		expect((await b.entry.askBeside(left))?.at).toBe(left.doubt.at ?? "");
		expect(count()).toBe(first + 4);
		expect(b.entry.beside).toEqual([]);
		// Nobody is in doubt of it any more, though the closed page's copy is still on the device.
		c.book.follow();
		pressure(c, "121", "78");
		expect(await c.entry.save("bp")).toBeTruthy();
		expect(count()).toBe(first + 5);
	});

test("an entry in doubt that he threw away is not shown again, and one that stands beside his words stays apart from them", async () => {
	await start();
	const [a, b] = [await tab(), await tab()];
	pressure(a, "121", "78");
	server.lose = 1;
	await a.entry.save("bp");
	a.book.close();
	pressure(b, "121", "78");
	await b.entry.save("bp");
	b.book.close();
	const c = await tab();
	expect([c.entry.doubt, ...c.entry.beside.map(({ doubt }) => doubt)]).toEqual(
		expect.arrayContaining([undefined, a.entry.doubt]),
	);
	c.entry.clear();
	const before = count();
	const [d, e] = [await tab(), await tab()];
	pressure(d, "121", "78");
	server.down = true;
	await d.entry.save("bp");
	server.down = false;
	pressure(e, "121", "78");
	await e.entry.save("bp");
	const [left] = e.entry.beside;
	if (!left) throw new Error("it is not shown");
	e.entry.dropBeside(left);
	expect(await e.entry.save("bp")).toBeTruthy();
	expect(count()).toBe(before + 1);
});

test("a field that he emptied is a word of his: another page's change does not let it go", async () => {
	await start();
	const [first] = server.space().records;
	if (first) first.vals.note = "before";
	const [a, b] = [await tab(), await tab()];
	b.sheet.write("sys", "");
	a.sheet.write("note", "");
	expect(await a.sheet.save()).toBe(true);
	b.book.follow();
	expect(b.sheet.typed).toEqual({ sys: "" });
	// The very same change is the one that was saved.
	b.sheet.clear();
	const c = await tab();
	c.sheet.write("note", "");
	b.sheet.write("note", "");
	expect(await c.sheet.save()).toBe(true);
	b.book.follow();
	expect(b.sheet.typed).toEqual({});
});

test("the same words for another kind are not those that were saved", async () => {
	await start();
	const [a, b] = [await tab(), await tab()];
	a.entry.write("kg", "note", "tired");
	a.entry.write("kg", "kg", "70");
	b.entry.write("bp", "note", "tired");
	b.entry.write("bp", "kg", "70");
	await a.entry.save("kg");
	b.book.follow();
	expect(b.entry.typed("bp")).toEqual({ note: "tired", kg: "70" });
});

/** Words of a page whose answer was lost, beside those of another one. */
const inDoubt = async (put: (tab: Tab, one: string) => Promise<unknown>) => {
	const [a, b] = [await tab(), await tab()];
	server.lose = 1;
	await put(a, "first");
	server.down = true;
	await put(b, "second");
	server.down = false;
	a.book.close();
	b.book.close();
	return tab();
};

test("words beside that are asked for twice at once are asked for once, and both of two in doubt stay", async () => {
	await start();
	const { entry } = await inDoubt(({ entry }, note) => {
		pressure({ entry } as Tab, "121", "78");
		entry.write("bp", "note", note);
		return entry.save("bp");
	});
	const [beside, ...more] = entry.beside;
	if (!beside) throw new Error("nothing stands beside");
	expect(more).toEqual([]);
	expect([entry.typed("bp").note, beside.typed.note].toSorted()).toEqual([
		"first",
		"second",
	]);
	expect(entry.doubt?.requestId).not.toBe(beside.doubt?.requestId ?? "");
	const writes = server.writes().length;
	await Promise.all([entry.askBeside(beside), entry.askBeside(beside)]);
	expect(server.writes()).toHaveLength(writes + 1);
	expect(entry.beside).toEqual([]);
	expect(entry.doubt).toBeDefined();
});

test("words beside that turned out to be saved are let go on every other page", async () => {
	await start();
	const [a, b, other] = [await tab(), await tab(), await tab()];
	const put = ({ entry, sheet }: Tab, note: string) => {
		pressure({ entry } as Tab, "121", "78");
		entry.write("bp", "note", note);
		sheet.write("note", note);
	};
	const save = ({ entry, sheet }: Tab) =>
		Promise.all([entry.save("bp"), sheet.save()]);
	put(a, "first");
	server.down = true;
	await save(a);
	server.down = false;
	put(b, "second");
	server.lose = 2;
	await save(b);
	a.book.close();
	b.book.close();
	const { entry, sheet } = await tab();
	const [form] = entry.beside;
	const [change] = sheet.beside;
	if (!form || !change) throw new Error("nothing stands beside");
	expect([form.typed.note, change.typed.note]).toEqual(["second", "second"]);
	put(other, "second");
	expect(await entry.askBeside(form)).toBeTruthy();
	await sheet.askBeside(change);
	expect([entry.beside, sheet.beside]).toEqual([[], []]);
	other.book.follow();
	expect(other.entry.typed("bp")).toEqual({});
	expect(other.sheet.typed).toEqual({});
});

test("the same for changes of one record", async () => {
	await start();
	const { sheet } = await inDoubt(({ sheet }, note) => {
		sheet.write("note", note);
		return sheet.save();
	});
	const [beside, ...more] = sheet.beside;
	if (!beside) throw new Error("nothing stands beside");
	expect(more).toEqual([]);
	const writes = server.writes().length;
	await Promise.all([sheet.askBeside(beside), sheet.askBeside(beside)]);
	expect(server.writes()).toHaveLength(writes + 1);
	expect(sheet.doubt).toBeDefined();
});

test("letting go of the change in the sheet leaves the one beside it", async () => {
	await start();
	const a = await tab();
	const b = await tab();
	a.sheet.write("note", "first");
	b.sheet.write("note", "second");
	a.book.close();
	b.book.close();
	const { sheet } = await tab();
	const [beside] = sheet.beside;
	sheet.letGo();
	expect(sheet.typed).toEqual({});
	expect(sheet.beside).toEqual(beside ? [beside] : []);
	expect(beside).toBeDefined();
});
