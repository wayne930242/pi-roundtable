// The sheet that changes one record: what he types in it stays until he saves it or closes the sheet
// himself, and what becomes of his press is told whether the sheet is still open or not.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { health } from "../../src/space/example/health.ts";
import { mayLeave } from "./leave.ts";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

/** The page with the table of all records. */
const LOG = health.pages.find(({ id }) => id === "log")?.name ?? "";

let f: SpacePageFixture;
let server: SpaceServer;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const row = () => f.find('[data-el="all"] tbody tr');
const sheet = () => f.find("dialog[open]");
const typed = (name: string) =>
	f.find<HTMLInputElement>(`dialog[open] [name="${name}"]`)?.value;
const press = (text: string) => f.page.click(f.button(text, "dialog[open]"));
const device = () => JSON.stringify({ ...localStorage });
/** The record of the first row. */
const held = () => {
	const [found] = server
		.space()
		.records.toSorted((a, b) => b.at.localeCompare(a.at));
	if (!found) throw new Error("no record");
	return found;
};
const openRow = async () => {
	await f.page.click(row()?.querySelector("button") ?? null);
	await f.until(sheet, "the sheet");
};
const start = async (over = spaceServer(), owner = "owner") => {
	server = over;
	await f.open(over, owner);
	await f.show();
	await f.page.click(f.button(LOG));
};
const shut = () => f.until(() => !sheet(), "closed");
/** Every answer waits until what it gives is called. */
const holdAnswers = () => {
	let go = () => {};
	server.hold = new Promise((resolve) => {
		go = resolve;
	});
	return () => {
		server.hold = undefined;
		go();
	};
};

test("words typed in it outlast a reload and a refused read, are counted, and go once they are saved", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "a long remark");
	expect(f.book.unsaved()).toBe(1);
	await start(server);
	expect(sheet()).toBeNull();
	expect(f.book.unsaved()).toBe(1);
	await openRow();
	expect(typed("note")).toBe("a long remark");
	server.bar = 404;
	await f.page.act(() => f.book.again());
	await f.until(() => f.text().includes("not here any more"), "cleared");
	expect(f.text()).not.toContain("a long remark");
	expect(f.book.unsaved()).toBe(1);
	server.bar = undefined;
	await f.page.act(() => f.book.again());
	await f.until(row, "the table");
	await openRow();
	expect(typed("note")).toBe("a long remark");
	await press("Save");
	await f.until(() => row()?.textContent.includes("a long remark"), "saved");
	expect(f.book.unsaved()).toBe(0);
	expect(device()).not.toContain("a long remark");
});

test("closing it lets the words go, by its button and by Escape", async () => {
	await start();
	for (const close of [
		() => press("Close"),
		() =>
			f.page.act(() => {
				sheet()?.dispatchEvent(new Event("cancel", { cancelable: true }));
			}),
	]) {
		await openRow();
		await f.type('dialog[open] [name="note"]', "half a thought");
		expect(device()).toContain("half a thought");
		await close();
		await shut();
		expect(f.book.unsaved()).toBe(0);
		expect(device()).not.toContain("half a thought");
		await openRow();
		expect(typed("note")).not.toBe("half a thought");
		await press("Close");
		await shut();
	}
});

test("words in it are asked about before a logout, and are nobody else's", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "mine alone");
	const said = await Promise.race([
		mayLeave(f.book).then(() => "went"),
		Bun.sleep(20).then(() => "asked"),
	]);
	expect(said).toBe("asked");
	await start(server, "someone-else");
	expect(device()).not.toContain("mine alone");
	await openRow();
	expect(typed("note")).not.toBe("mine alone");
});

test("a record that changed since he typed is shown beside his words, also after a reload", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "his words");
	const record = held();
	record.vals = { ...record.vals, note: "from elsewhere" };
	record.version += 1;
	for (let page = 0; page < 2; page += 1) {
		await start(server);
		await openRow();
		await f.until(
			() => sheet()?.textContent.includes("changed elsewhere"),
			"told",
		);
		expect(sheet()?.textContent).toContain("from elsewhere");
		expect(typed("note")).toBe("his words");
	}
	await press("Save");
	await shut();
	expect(record.vals.note).toBe("his words");
	expect(server.writes()).toHaveLength(1);
});

test("a remark that changed while the sheet was open is shown before his own replaces it", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "his words");
	const record = held();
	record.vals = { ...record.vals, note: "from elsewhere" };
	record.version += 1;
	await press("Save");
	await f.until(() => sheet()?.textContent.includes("from elsewhere"), "shown");
	expect(typed("note")).toBe("his words");
	expect(record.vals.note).toBe("from elsewhere");
	await press("Save");
	await shut();
	expect(record.vals.note).toBe("his words");
});

test("closed while its save is refused for a newer remark, it shows that remark when it opens again", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "his words");
	const record = held();
	record.vals = { ...record.vals, note: "from elsewhere" };
	record.version += 1;
	const go = holdAnswers();
	await press("Save");
	await press("Close");
	await shut();
	go();
	await f.until(() => f.text().includes("changed elsewhere"), "the refusal");
	await openRow();
	await f.until(() => sheet()?.textContent.includes("from elsewhere"), "shown");
	expect(typed("note")).toBe("his words");
	expect(record.vals.note).toBe("from elsewhere");
	await press("Save");
	await shut();
	expect(record.vals.note).toBe("his words");
});

test("a record changed and then deleted elsewhere shows what changed once it is put back", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "his words");
	const record = held();
	record.vals = { ...record.vals, note: "from elsewhere" };
	record.version += 2;
	record.gone = true;
	await press("Save");
	await f.until(
		() => sheet()?.textContent.includes("deleted elsewhere"),
		"told",
	);
	await press("Put it back");
	await f.until(() => sheet()?.textContent.includes("from elsewhere"), "shown");
	expect(typed("note")).toBe("his words");
});

test("put back for his words, with the answer lost and a reload, they are still there to be saved", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "still mine");
	const record = held();
	record.gone = true;
	record.version += 1;
	await press("Save");
	await f.until(
		() => sheet()?.textContent.includes("deleted elsewhere"),
		"told",
	);
	server.lose = 1;
	await press("Put it back");
	await f.until(() => sheet()?.textContent.includes("Not sure"), "the doubt");
	await start(server);
	await openRow();
	await press("Ask again");
	await f.until(() => !sheet()?.textContent.includes("Not sure"), "the answer");
	expect(record.gone).toBe(false);
	expect(typed("note")).toBe("still mine");
	expect(f.book.unsaved()).toBe(1);
	await press("Save");
	await shut();
	expect(record.vals.note).toBe("still mine");
	expect(f.book.unsaved()).toBe(0);
});

test("words for a field it has no more outlast its closing and a save of another field", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "a thought to keep");
	const kept = server.space();
	const def = structuredClone(health);
	for (const { fields } of def.kinds)
		for (const field of fields) if (field.id === "note") field.retired = true;
	kept.view = { ...kept.view, version: 2, rev: 9, def };
	await start(server);
	const strip = () => f.find(".space-left")?.textContent;
	expect(strip()).toContain("a thought to keep");
	await openRow();
	await press("Close");
	await shut();
	expect(device()).toContain("a thought to keep");
	await f.until(() => strip()?.includes("a thought to keep"), "the strip");
	await openRow();
	await f.type('dialog[open] [name="sys"]', "118");
	await press("Save");
	await shut();
	expect(held().vals.sys).toBe(118);
	await f.until(() => strip()?.includes("a thought to keep"), "still there");
	expect(device()).toContain("a thought to keep");
	expect(f.book.unsaved()).toBe(1);
	await f.page.click(f.button("Throw away", ".space-left"));
	expect(f.find(".space-left")).toBeNull();
	expect(f.book.unsaved()).toBe(0);
});

test("a change without an answer outlasts a reload under its own id, and he may let it go", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "sent once");
	server.lose = 1;
	await press("Save");
	await f.until(() => sheet()?.textContent.includes("Not sure"), "the doubt");
	await start(server);
	await openRow();
	expect(sheet()?.textContent).toContain("Not sure");
	server.bar = 404;
	await press("Ask again");
	await f.until(() => server.writes().length === 2, "asked");
	server.bar = undefined;
	await f.page.act(() => f.book.again());
	await f.until(row, "the table");
	await openRow();
	await press("Ask again");
	await shut();
	const ids = server.writes().map(({ body }) => body.requestId);
	expect(ids).toHaveLength(3);
	expect(new Set(ids).size).toBe(1);
	expect(held().version).toBe(2);
	expect(f.book.unsaved()).toBe(0);
	await openRow();
	await f.type('dialog[open] [name="note"]', "sent again");
	server.lose = 1;
	await press("Save");
	await f.until(() => sheet()?.textContent.includes("Not sure"), "the doubt");
	await press("Throw away");
	await shut();
	expect(f.book.unsaved()).toBe(0);
});

test("closed while it saves, the outcome is told in a notice, and refused words are still there", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "too late");
	let go = holdAnswers();
	server.refuse = Response.json({ error: "x", code: "full" }, { status: 409 });
	await press("Save");
	await press("Close");
	await shut();
	go();
	await f.until(
		() => f.text().includes("holds as many records as it can"),
		"the refusal",
	);
	await openRow();
	expect(typed("note")).toBe("too late");
	go = holdAnswers();
	server.lose = 1;
	await press("Save");
	await press("Close");
	await shut();
	go();
	await f.until(() => f.text().includes("Not sure whether"), "the doubt");
	await f.page.click(f.button("Ask again"));
	await f.until(() => f.text().includes("saved after all"), "the answer");
	expect(held().version).toBe(2);
	expect(f.book.unsaved()).toBe(0);
});

test("a record deleted from its sheet leaves nothing to be saved", async () => {
	await start();
	await openRow();
	await press("Delete");
	await shut();
	expect(held().gone).toBe(true);
	expect(f.book.unsaved()).toBe(0);
	expect(device()).not.toContain(`rt-space:owner:${uuid(1)}/changes`);
});

test("a record deleted elsewhere is named so, can be put back, and then takes his words", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "still mine");
	const record = held();
	record.gone = true;
	record.version += 1;
	await press("Save");
	await f.until(
		() => sheet()?.textContent.includes("deleted elsewhere"),
		"told",
	);
	expect(sheet()?.textContent).not.toContain("changed elsewhere");
	expect(() => f.button("Delete", "dialog[open]")).toThrow();
	await press("Put it back");
	await f.until(() => !record.gone, "put back");
	await f.until(
		() => !sheet()?.textContent.includes("deleted elsewhere"),
		"told so",
	);
	expect(typed("note")).toBe("still mine");
	await press("Save");
	await shut();
	expect(record.vals.note).toBe("still mine");
	expect(f.book.unsaved()).toBe(0);
});

test("words for a record that no table shows any more are kept in view, to copy or to throw away", async () => {
	await start();
	await openRow();
	await f.type('dialog[open] [name="note"]', "a thought to keep");
	const kept = server.space();
	const def = {
		...health,
		pages: health.pages.filter(({ id }) => id !== "log" && id !== "bp"),
	};
	kept.view = { ...kept.view, version: 2, rev: 9, def };
	await f.page.act(() => f.book.changed([uuid(1)]));
	await f.until(
		() => f.find(".space-left")?.textContent.includes("a thought to keep"),
		"the strip",
	);
	await f.page.click(f.button("Throw away", ".space-left"));
	expect(f.find(".space-left")).toBeNull();
	expect(f.book.unsaved()).toBe(0);
});
