// What a person types into a Space: it outlasts an answer that arrives, leaving the page and a
// reload, is nobody else's, is saved once whatever the line does, and can be taken back.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { health } from "../../src/space/example/health.ts";
import { reading } from "../../src/space/fixtures/defs/every-part.ts";
import { forgetNotes } from "../lib/pocket-device.ts";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
let server: SpaceServer;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const ENTRY = '[data-el="entry"]';
const field = (name: string, el = ENTRY) => `${el} [name="${name}"]`;
const value = (name: string, el = ENTRY) =>
	f.find<HTMLInputElement>(field(name, el))?.value;
const words = (el: string) => f.find(`[data-el="${el}"]`)?.textContent ?? "";
const count = () => server.space().records.filter((one) => !one.gone).length;
const start = async (over = spaceServer(), owner = "owner") => {
	server = over;
	await f.open(over, owner);
	await f.show();
};
const fill = async () => {
	await f.type(field("sys"), "121");
	await f.type(field("dia"), "78");
};
const press = (text: string, scope = ENTRY) =>
	f.page.click(f.button(text, scope));

test("composed Chinese stands while an answer arrives, and Enter during it saves nothing", async () => {
	await start();
	const note = f.find<HTMLInputElement>(field("note"));
	await f.page.act(() => {
		note?.dispatchEvent(new CompositionEvent("compositionstart"));
	});
	await f.type(field("note"), "早ㄘㄢ");
	server.space().view.rev += 1;
	server.space().records.push({
		id: uuid(900),
		kind: "bp",
		at: "2026-02-01T08:00:00Z",
		vals: { sys: 111, dia: 71 },
		version: 1,
	});
	await f.page.act(() => f.book.changed([uuid(1)]));
	await f.until(() => words("nums").includes("111/71"), "the new number");
	expect(value("note")).toBe("早ㄘㄢ");
	expect(f.find(field("note")) === note).toBe(true);
	await f.key(note, "Enter", { isComposing: true });
	await f.key(note, "Enter", { keyCode: 229 });
	expect(server.writes()).toEqual([]);
});

test("an entry is saved once, the numbers follow, and the words go", async () => {
	await start();
	const before = count();
	await fill();
	await press("Save");
	await f.until(() => words("nums").includes("121/78"), "the new number");
	expect(count()).toBe(before + 1);
	expect(value("sys")).toBe("");
	expect(server.writes()[0]).toMatchObject({
		method: "POST",
		body: { kind: "bp", vals: { sys: 121, dia: 78 } },
	});
	expect(f.text()).toContain("Recorded 121/78");
	await f.page.click(f.button("Undo"));
	await f.until(() => count() === before, "taken back");
	await f.until(() => !words("nums").includes("121/78"), "the old number");
});

test("what is missing or out of bounds is told at its field, and nothing is sent", async () => {
	await start();
	await f.type(field("sys"), "12x");
	await press("Save");
	expect(words("entry")).toContain("a number");
	expect(f.find(field("sys"))?.getAttribute("aria-invalid")).toBe("true");
	await f.type(field("sys"), "999");
	await f.type(field("dia"), "78");
	await press("Save");
	expect(words("entry")).toContain("260");
	expect(server.writes()).toEqual([]);
	// Digits as a Chinese keyboard writes them are digits.
	await f.type(field("sys"), "１２１");
	await press("Save");
	await f.until(() => server.writes().length === 1, "sent");
	expect(server.writes()[0]?.body.vals).toEqual({ sys: 121, dia: 78 });
});

test("words outlast another kind, another page and a reload, until he saves them", async () => {
	await start();
	await f.type(field("note"), "after a walk");
	const kinds = f.page.container.querySelectorAll<HTMLInputElement>(
		`${ENTRY} input[type="radio"]`,
	);
	await f.page.click(kinds[1] ?? null);
	await f.type(field("kg"), "61.5");
	await f.page.click(kinds[0] ?? null);
	expect(value("note")).toBe("after a walk");
	await f.page.click(f.button("趨勢"));
	await f.page.click(f.button("今天"));
	expect(value("note")).toBe("after a walk");
	await start(server);
	expect(value("note")).toBe("after a walk");
	await fill();
	await press("Save");
	await f.until(() => value("note") === "", "saved");
	await start(server);
	expect(value("note")).toBe("");
});

test("nothing of one login shows in another, and a logout leaves nothing on the device", async () => {
	await start();
	await f.type(field("note"), "mine alone");
	await start(server, "someone-else");
	expect(value("note")).toBe("");
	expect(JSON.stringify({ ...localStorage })).not.toContain("mine alone");
	await start(server);
	expect(value("note")).toBe("");
	await f.type(field("note"), "mine again");
	forgetNotes();
	expect(JSON.stringify({ ...localStorage })).not.toContain("mine again");
	// A page that outlives the logout writes nothing back.
	await f.type(field("note"), "mine still");
	expect(JSON.stringify({ ...localStorage })).not.toContain("mine still");
});

test("a lost answer is told, outlasts a reload, and is asked again under the same id: one record", async () => {
	await start();
	const before = count();
	await fill();
	server.lose = 1;
	await press("Save");
	await f.until(
		() => words("entry").includes("Not sure whether it was saved"),
		"the doubt",
	);
	expect(f.text()).not.toContain("Recorded");
	// The words stand and cannot change meanwhile, so one entry never has two contents.
	expect(value("sys")).toBe("121");
	expect(f.find<HTMLInputElement>(field("sys"))?.readOnly).toBe(true);
	await start(server);
	expect(words("entry")).toContain("Not sure whether it was saved");
	await press("Ask again");
	await f.until(() => f.text().includes("only once"), "the answer");
	const [first, second] = server.writes();
	expect(second?.body).toEqual(first?.body ?? {});
	expect(count()).toBe(before + 1);
	expect(value("sys")).toBe("");
});

test("a refusal is worded, and the words stay for another try with an id of its own", async () => {
	await start();
	await fill();
	for (const [code, said] of [
		["full", "holds as many records as it can"],
		["enough", "You added 200 entries here today. You can go on tomorrow."],
		["changed", "has just changed"],
		["archived", "is archived"],
		["reused", "Press again"],
	] as const) {
		server.refuse = Response.json({ error: "x", code }, { status: 409 });
		await press("Save");
		await f.until(() => words("entry").includes(said), code);
		expect(value("sys")).toBe("121");
	}
	const ids = server.writes().map(({ body }) => body.requestId);
	expect(new Set(ids).size).toBe(5);
	server.refuse = Response.json(
		{ error: "x", code: "values", fields: { dia: "too_large" } },
		{ status: 400 },
	);
	await press("Save");
	await f.until(
		() => f.find(field("dia"))?.getAttribute("aria-invalid") === "true",
		"the field",
	);
});

test("a record is changed, removed and put back from its table", async () => {
	await start();
	await f.page.click(f.button("紀錄"));
	const before = count();
	const row = () => f.find('[data-el="all"] tbody tr');
	const said = row()?.textContent ?? "";
	await f.page.click(row()?.querySelector("button") ?? null);
	await f.type('dialog [name="sys"]', "118");
	await press("Save", "dialog");
	await f.until(() => row()?.textContent.includes("118/"), "changed");
	expect(server.writes()[0]).toMatchObject({
		method: "PATCH",
		body: { version: 1, vals: { sys: 118 } },
	});
	await f.page.click(row()?.querySelector("button") ?? null);
	await press("Delete", "dialog");
	await f.until(() => count() === before - 1, "removed");
	await f.page.click(f.button("Undo"));
	await f.until(() => count() === before, "put back");
	await f.until(() => row()?.textContent.includes("118/"), "shown again");
	expect(row()?.textContent).not.toBe(said);
});

test("a record that changed elsewhere is shown beside his words, and his go in on the next press", async () => {
	await start();
	await f.page.click(f.button("紀錄"));
	const row = () => f.find('[data-el="all"] tbody tr');
	await f.page.click(row()?.querySelector("button") ?? null);
	await f.type('dialog [name="sys"]', "118");
	const held = server
		.space()
		.records.filter(({ kind }) => kind === "bp")
		.sort((a, b) => (a.at < b.at ? 1 : -1))[0];
	if (!held) throw new Error("no record");
	held.vals = { ...held.vals, sys: 140 };
	held.version = 2;
	await press("Save", "dialog");
	await f.until(() => f.find("dialog")?.textContent.includes("140"), "both");
	expect(value("sys", "dialog")).toBe("118");
	await press("Save", "dialog");
	await f.until(() => row()?.textContent.includes("118/"), "changed");
	expect(held.version).toBe(3);
});

test("a tick stands at once, and goes back when the server refuses it", async () => {
	server = spaceServer([{ def: reading }]);
	await f.open(server);
	await f.show();
	const tick = () =>
		f.find<HTMLInputElement>('[data-el="list"] input[type="checkbox"]');
	const was = tick()?.checked;
	let go = () => {};
	server.hold = new Promise((resolve) => {
		go = resolve;
	});
	await f.page.click(tick());
	expect(tick()?.checked).toBe(!was);
	server.hold = undefined;
	go();
	await f.settle(20);
	expect(tick()?.checked).toBe(!was);
	server.refuse = Response.json({ error: "x", code: "full" }, { status: 409 });
	await f.page.click(tick());
	await f.until(() => tick()?.checked === !was, "back");
	expect(f.text()).toContain("holds as many records as it can");
	const before = count();
	await f.type('[data-el="list"] [name="title"]', "A new book");
	await press("Add", '[data-el="list"]');
	await f.until(() => count() === before + 1, "added");
	await f.until(() => words("list").includes("A new book"), "listed");
});

test("a tick taken back while the page reads again goes to the server too", async () => {
	server = spaceServer([{ def: reading }]);
	await f.open(server);
	await f.show();
	const tick = () =>
		f.find<HTMLInputElement>('[data-el="list"] input[type="checkbox"]');
	const was = tick()?.checked;
	const real = server.answer;
	server.answer = async (path, query, init) => {
		const answer = await real(path, query, init);
		if ((init?.method ?? "GET") === "GET") await Bun.sleep(60);
		return answer;
	};
	await f.page.click(tick());
	await f.until(() => server.writes().length === 1, "sent");
	await f.settle(20);
	await f.page.click(tick());
	expect(tick()?.checked).toBe(was);
	await f.until(() => server.writes().length === 2, "taken back");
	await f.settle(200);
	expect(tick()?.checked).toBe(was);
});

test("words a full device has no room for are asked about before a logout all the same", async () => {
	const real = globalThis.localStorage;
	const full = new Proxy(real, {
		get: (storage, name) =>
			name === "setItem"
				? (key: string, value: string) => {
						if (key.startsWith("rt-space:")) throw new Error("full");
						storage.setItem(key, value);
					}
				: typeof Reflect.get(storage, name) === "function"
					? Reflect.get(storage, name).bind(storage)
					: Reflect.get(storage, name),
	});
	const put = (value: Storage) =>
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			value,
		});
	put(full);
	try {
		await start();
		await f.type(field("note"), "half a thought");
		expect(JSON.stringify({ ...real })).not.toContain("half a thought");
		expect(f.book.unsaved()).toBe(1);
		await f.type(field("note"), "");
		expect(f.book.unsaved()).toBe(0);
	} finally {
		put(real);
	}
});

test("a choice of a drop-down goes out as it is written, spaces and all", async () => {
	const def = structuredClone(health);
	const choices = ["far  apart", "b", "c", "d", "e"];
	def.kinds[0]?.fields.push({
		id: "where",
		name: "Where",
		type: "choice",
		choices,
		optional: true,
	});
	await start(spaceServer([{ def }]));
	const options = [
		...(f.find(field("where"))?.querySelectorAll("option") ?? []),
	];
	expect(options.map((one) => one.getAttribute("value"))).toEqual([
		"",
		...choices,
	]);
});

test("words whose field a new version dropped are kept in view, to copy or to throw away", async () => {
	await start();
	await f.type(field("note"), "a thought to keep");
	const kept = server.space();
	const def = structuredClone(health);
	const note = def.kinds[0]?.fields.find(({ id }) => id === "note");
	if (note) note.retired = true;
	kept.view = { ...kept.view, version: 2, rev: 9, def };
	await f.page.act(() => f.book.changed([uuid(1)]));
	await f.until(
		() => f.find(".space-left")?.textContent.includes("a thought to keep"),
		"the strip",
	);
	await press("Throw away", ".space-left");
	expect(f.find(".space-left")).toBeNull();
	await start(server);
	expect(f.find(".space-left")).toBeNull();
});

test("saving or letting go what the form shows leaves the words of a dropped field in view", async () => {
	await start();
	const before = count();
	await f.type(field("note"), "a thought to keep");
	const kept = server.space();
	const def = structuredClone(health);
	const note = def.kinds[0]?.fields.find(({ id }) => id === "note");
	if (note) note.retired = true;
	kept.view = { ...kept.view, version: 2, rev: 9, def };
	await f.page.act(() => f.book.changed([uuid(1)]));
	const strip = () => f.find(".space-left")?.textContent;
	await f.until(() => strip()?.includes("a thought to keep"), "the strip");
	await fill();
	await press("Save");
	await f.until(() => words("nums").includes("121/78"), "the new number");
	expect(value("sys")).toBe("");
	expect(strip()).toContain("a thought to keep");
	await fill();
	server.lose = 1;
	await press("Save");
	await f.until(() => words("entry").includes("Not sure"), "the doubt");
	await press("Throw away");
	expect(value("sys")).toBe("");
	expect(strip()).toContain("a thought to keep");
	expect(count()).toBe(before + 2);
	await press("Throw away", ".space-left");
	expect(f.book.unsaved()).toBe(0);
});

test("a person it is shared with adds an entry, is told whose it is then, and gets no control of the owner", async () => {
	await start(spaceServer([{ more: { by: "Ada" } }]));
	expect(words("entry")).toContain("only Ada can change it");
	await fill();
	await press("Save");
	await f.until(() => f.text().includes("Recorded 121/78"), "saved");
	expect(() => f.button("Undo")).toThrow();
	await f.page.click(f.button("紀錄"));
	expect(f.find('[data-el="all"] tbody button')).toBeNull();
});
