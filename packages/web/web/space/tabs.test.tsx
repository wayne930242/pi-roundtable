// Two pages of one login over one device: a page lets go of words that were saved or dropped in the
// other one, and never of words that were typed in itself.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type KeptBook, keepSpaces } from "./keep.ts";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
let server: SpaceServer;
let other: KeptBook | undefined;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(async () => {
	other?.stop();
	other = undefined;
	await f.reset();
});
afterAll(() => f.close());

const ENTRY = '[data-el="entry"]';
const count = () => server.space().records.filter((one) => !one.gone).length;
const start = async () => {
	server = spaceServer();
	await f.open(server);
	await f.show();
};
/** Another page of the same login, which finds what this one has kept so far. */
const second = async () => {
	other = keepSpaces("owner");
	const space = other.book.space(uuid(1));
	await space.load();
	space.held();
	return { book: other.book, space, entry: space.words("entry") };
};
const type = (name: string, text: string) =>
	f.type(`${ENTRY} [name="${name}"]`, text);
const save = async () => {
	const before = count();
	await f.page.click(f.button("Save", ENTRY));
	await f.until(() => count() === before + 1 && !f.book.unsaved(), "saved");
};
const fill = async () => {
	await type("sys", "121");
	await type("dia", "78");
};
/** The browser tells the other pages of a name that is gone; here both pages are one. */
const tell = () =>
	f.page.act(() => {
		window.dispatchEvent(
			Object.assign(new Event("storage"), { key: "gone", newValue: null }),
		);
	});

test("words saved in one page are no longer counted, shown or saved in the other", async () => {
	await start();
	await fill();
	const { book, entry } = await second();
	expect(entry.typed("bp")).toEqual({ sys: "121", dia: "78" });
	expect(book.unsaved()).toBe(1);
	await save();
	const before = count();
	expect(await entry.save("bp")).toBeUndefined();
	expect(count()).toBe(before);
	expect(book.unsaved()).toBe(0);
	expect(entry.typed("bp")).toEqual({});
	// The rest of the device holds times and marks, in which any number can stand.
	expect(
		Object.keys({ ...localStorage }).filter((key) => key.includes("/words/")),
	).toEqual([]);
});

test("a page is told when the other one lets words go", async () => {
	await start();
	await fill();
	const { entry } = await second();
	await tell();
	expect(entry.typed("bp")).toEqual({ sys: "121", dia: "78" });
	await save();
	await tell();
	expect(entry.typed("bp")).toEqual({});
});

test("words typed in the other page stay there, whatever becomes of the first ones", async () => {
	await start();
	await fill();
	const { book, entry } = await second();
	entry.write("bp", "note", "typed here");
	const before = count();
	await f.page.click(f.button("Save", ENTRY));
	await f.until(() => count() === before + 1, "saved");
	expect(f.find<HTMLInputElement>(`${ENTRY} [name="sys"]`)?.value).toBe("");
	await tell();
	expect(book.unsaved()).toBe(1);
	expect(entry.typed("bp")).toMatchObject({ note: "typed here" });
	// A reload of that page would find nothing else.
	expect(JSON.stringify({ ...localStorage })).toContain("typed here");
});

test("a change of a record goes the same way", async () => {
	await start();
	const [first] = server.space().records;
	if (!first) throw new Error("no record");
	const row = { ...first, value: null, text: "", when: "" };
	const mine = f.book.space(uuid(1)).correction(first.id);
	mine.open(row);
	mine.write("note", "from the first page");
	const { book, space } = await second();
	const copy = space.correction(first.id).open(row);
	expect(copy.typed).toEqual({ note: "from the first page" });
	expect(await mine.save()).toBe(true);
	expect(book.unsaved()).toBe(0);
	expect(copy.typed).toEqual({});
	copy.write("note", "from the second page");
	mine.open(row);
	mine.write("note", "again");
	mine.leave();
	await tell();
	expect(copy.typed).toEqual({ note: "from the second page" });
	expect(book.unsaved()).toBe(1);
});

/** Everything he can read on the page: what stands in a field too. */
const seen = () =>
	[
		f.text(),
		...[...f.page.container.querySelectorAll("input")].map((one) => one.value),
	].join(" ");
/** The page loads again; the other one stays as it is. */
const reload = async () => {
	await f.open(server);
	await f.show();
};
/** The browser tells the other pages of each write too, and each of them looks. */
const wrote = async () => {
	await f.page.act(() => {
		window.dispatchEvent(
			Object.assign(new Event("storage"), {
				key: "rt-space:owner:x",
				newValue: "{}",
			}),
		);
		// The first page of these tests stands without the listener of its shell.
		f.book.follow();
	});
};

test("two pages with other words for one form lose neither: after a reload both are there", async () => {
	await start();
	const { entry, book } = await second();
	await type("sys", "121");
	await type("note", "written for ten minutes");
	entry.write("bp", "sys", "147");
	entry.write("bp", "note", "from the other page");
	await reload();
	for (const words of [
		"121",
		"written for ten minutes",
		"147",
		"from the other page",
	])
		expect(seen()).toContain(words);
	// They stand in one place, and are never mixed into one record.
	expect(f.book.unsaved()).toBe(1);
	expect([
		["121", "written for ten minutes"],
		["147", "from the other page"],
	]).toContainEqual(
		["sys", "note"].map(
			(name) =>
				f.find<HTMLInputElement>(`${ENTRY} [name="${name}"]`)?.value ?? "",
		),
	);
	book.close();
});

test("a page that took up the words of another and wrote on leaves them to it", async () => {
	await start();
	await type("note", "first thought");
	const { entry } = await second();
	entry.write("bp", "note", "something else");
	await wrote();
	await reload();
	expect(seen()).toContain("first thought");
	expect(seen()).toContain("something else");
	// Letting one go is not letting the other go, and it is no longer there after a reload.
	await f.page.click(f.button("Throw away", ".space-left"));
	const left = f.find<HTMLInputElement>(`${ENTRY} [name="note"]`)?.value ?? "";
	await reload();
	expect(seen()).toContain(left);
	expect(f.find(".space-left")).toBeNull();
});

test("saving the words of one page leaves those of the other, and the same words stand there once", async () => {
	await start();
	const { entry } = await second();
	await fill();
	entry.write("bp", "note", "from the other page");
	await reload();
	const strip = f.find(".space-left");
	expect(strip).toBeTruthy();
	if (f.find<HTMLInputElement>(`${ENTRY} [name="sys"]`)?.value !== "121") {
		await fill();
	}
	const before = count();
	await f.page.click(f.button("Save", ENTRY));
	await f.until(() => count() === before + 1, "saved");
	await reload();
	expect(seen()).toContain("from the other page");
	await f.reset();

	await start();
	const { entry: twin } = await second();
	await type("note", "the very same");
	twin.write("bp", "note", "the very same");
	await reload();
	expect(f.find(".space-left")).toBeNull();
	expect(seen()).toContain("the very same");
});

test("an entry in doubt on one page keeps its request beside the words of the other", async () => {
	await start();
	const { entry } = await second();
	await type("note", "written here");
	entry.write("bp", "sys", "147");
	entry.write("bp", "dia", "91");
	server.lose = 1;
	await entry.save("bp");
	expect(entry.doubt).toBeDefined();
	const before = count();
	await reload();
	expect(seen()).toContain("written here");
	expect(f.find(".space-left")?.textContent).toContain("147");
	await f.page.click(f.button("Ask again", ".space-left"));
	await f.until(() => !f.find(".space-left"), "asked");
	// It had arrived: it is one record, asked for twice under one id.
	expect(count()).toBe(before);
	expect(new Set(server.writes().map(({ body }) => body.requestId)).size).toBe(
		1,
	);
	expect(f.find<HTMLInputElement>(`${ENTRY} [name="note"]`)?.value).toBe(
		"written here",
	);
});

test("words of two pages for one record are both there after a reload, and go to nobody else", async () => {
	await start();
	const [first] = server.space().records;
	if (!first) throw new Error("no record");
	const row = { ...first, value: null, text: "", when: "" };
	const { space } = await second();
	const theirs = space.correction(first.id).open(row);
	f.book
		.space(uuid(1))
		.correction(first.id)
		.open(row)
		.write("note", "said on the first");
	theirs.write("note", "said on the second");
	await reload();
	const mine = f.book.space(uuid(1));
	const found = mine.correction(first.id);
	const texts = [`${found.typed.note}`, ...mine.left().map(({ text }) => text)];
	expect(texts.toSorted()).toEqual(["said on the first", "said on the second"]);
	expect(f.book.unsaved()).toBe(1);
	// He closes the sheet: that lets go of the words in it, and of no others.
	found.open(row).leave();
	await reload();
	expect(f.book.space(uuid(1)).held()).toHaveLength(1);
	other?.stop();
	other = undefined;
	await f.open(server, "someone");
	expect(JSON.stringify({ ...localStorage })).not.toContain("said on");
});
