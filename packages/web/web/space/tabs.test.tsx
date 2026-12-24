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
	expect(JSON.stringify({ ...localStorage })).not.toContain("121");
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
	await save();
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
