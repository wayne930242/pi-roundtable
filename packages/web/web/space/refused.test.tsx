// A refusal that says nothing of what became of a request: while a login cannot be checked, the
// server answers 404, or 401, for a Space that is there, and for a record it has just written.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { health } from "../../src/space/example/health.ts";
import { reading } from "../../src/space/fixtures/defs/every-part.ts";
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
const words = (el: string) => f.find(`[data-el="${el}"]`)?.textContent ?? "";
const count = () => server.space().records.filter((one) => !one.gone).length;
const start = async (over = spaceServer()) => {
	server = over;
	await f.open(over);
	await f.show();
};
const typed = (name: string) =>
	f.find<HTMLInputElement>(`${ENTRY} [name="${name}"]`)?.value;
const fill = async () => {
	await f.type(`${ENTRY} [name="sys"]`, "121");
	await f.type(`${ENTRY} [name="dia"]`, "78");
};
const press = (text: string, scope = ENTRY) =>
	f.page.click(f.button(text, scope));
const again = () => f.page.act(() => f.book.again());
const ids = () =>
	new Set(server.writes().map(({ body }) => String(body.requestId))).size;

test("a refused read clears the page at once, and the next one that is answered brings all of it back", async () => {
	await start();
	await f.type(`${ENTRY} [name="note"]`, "after a walk");
	server.bar = 404;
	await again();
	await f.until(() => f.text().includes("not here any more"), "cleared");
	expect(f.find('[data-el="nums"]')).toBeNull();
	expect(f.text()).not.toContain("after a walk");
	server.bar = undefined;
	await again();
	await f.until(() => f.find('[data-el="nums"]'), "the page");
	expect(f.page.container.querySelectorAll('[role="tab"]')).toHaveLength(
		health.pages.length,
	);
	expect(words("nums")).toMatch(/\d h/);
	expect(typed("note")).toBe("after a walk");
});

test("a page that was refused asks again by itself", async () => {
	await start();
	const real = globalThis.setTimeout;
	const waits: number[] = [];
	globalThis.setTimeout = ((run: () => void, ms = 0, ...more: []) => {
		waits.push(ms);
		// Each time it is refused it waits longer, and it can be refused more than once here.
		return real(run, ms >= 4000 ? 5 : ms, ...more);
	}) as typeof setTimeout;
	try {
		server.bar = 404;
		await again();
		await f.until(() => f.text().includes("not here any more"), "cleared");
		server.bar = undefined;
		await f.until(() => f.find('[data-el="nums"]'), "the page");
	} finally {
		globalThis.setTimeout = real;
	}
	expect(waits).toContain(4000);
});

for (const status of [404, 401, 403])
	test(`an entry in doubt keeps its request through a ${status} and a reload, and is one record`, async () => {
		await start();
		const before = count();
		await fill();
		server.lose = 1;
		await press("Save");
		await f.until(() => words("entry").includes("Not sure"), "the doubt");
		server.bar = status;
		await press("Ask again");
		await f.until(() => server.writes().length === 2, "asked");
		server.bar = undefined;
		await again();
		await f.until(() => words("entry").includes("Not sure"), "still in doubt");
		await start(server);
		expect(typed("sys")).toBe("121");
		await press("Ask again");
		await f.until(() => f.text().includes("only once"), "the answer");
		expect(ids()).toBe(1);
		expect(count()).toBe(before + 1);
	});

test("an entry that was stored and answered 404 is in doubt, not refused", async () => {
	await start();
	const before = count();
	await fill();
	server.barAfter = 404;
	await press("Save");
	await f.until(() => words("entry").includes("Not sure"), "the doubt");
	await press("Ask again");
	await f.until(() => f.text().includes("only once"), "the answer");
	expect(ids()).toBe(1);
	expect(count()).toBe(before + 1);
});

test("a person can always let an entry in doubt go, also where nothing shows its fields", async () => {
	await start();
	await fill();
	server.lose = 1;
	await press("Save");
	await f.until(() => words("entry").includes("Not sure"), "the doubt");
	expect(f.book.unsaved()).toBe(1);
	await press("Throw away");
	expect(typed("sys")).toBe("");
	expect(f.book.unsaved()).toBe(0);
	// The part it was typed into is gone from the page.
	await fill();
	server.lose = 1;
	await press("Save");
	await f.until(() => words("entry").includes("Not sure"), "the doubt");
	const kept = server.space();
	const [today, ...others] = health.pages;
	if (!today) throw new Error("no page");
	const { entry: _gone, ...els } = today.els;
	kept.view = {
		...kept.view,
		version: 2,
		rev: 9,
		def: { ...health, pages: [{ ...today, side: [], els }, ...others] },
	};
	await again();
	await f.until(() => f.find(".space-left"), "the strip");
	await press("Throw away", ".space-left");
	await f.until(() => !f.find(".space-left button"), "let go");
	expect(f.book.unsaved()).toBe(0);
	// And so is the Space, which shows none of the words then.
	server.space().view = { ...kept.view, version: 3, rev: 10, def: health };
	await again();
	await f.until(() => f.find(ENTRY), "the entry");
	await f.type(`${ENTRY} [name="note"]`, "half a thought");
	server.bar = 404;
	await again();
	await f.until(() => f.text().includes("not here any more"), "cleared");
	expect(f.text()).not.toContain("half a thought");
	await press("Throw away", ".space-alone");
	expect(f.book.unsaved()).toBe(0);
});

test("an entry in doubt without a word in it can be let go when its form is gone", async () => {
	const def = structuredClone(health);
	def.kinds.push({
		id: "pill",
		name: "Pill",
		show: "{took}",
		fields: [{ id: "took", name: "Took it", type: "check", optional: true }],
	});
	const [today] = def.pages;
	const part = today?.els.entry;
	if (part?.type !== "Entry") throw new Error("no entry");
	part.props = { ...part.props, kinds: ["pill"] };
	await start(spaceServer([{ def }]));
	server.lose = 1;
	await press("Save");
	await f.until(() => words("entry").includes("Not sure"), "the doubt");
	const kept = server.space();
	kept.view = { ...kept.view, version: 2, rev: 9, def: health };
	await again();
	await f.until(() => f.find(".space-left"), "the strip");
	expect(f.find(".space-left")?.textContent).toContain("Not sure");
	await press("Throw away", ".space-left");
	expect(f.find(".space-left")).toBeNull();
	expect(f.book.unsaved()).toBe(0);
});

test("a tick, and an undo, that got no answer ask again under their own id", async () => {
	await start(spaceServer([{ def: reading }]));
	const tick = () =>
		f.find<HTMLInputElement>('[data-el="list"] input[type="checkbox"]');
	const was = tick()?.checked;
	server.barAfter = 404;
	await f.page.click(tick());
	await f.until(() => server.writes().length === 2, "asked again");
	await f.until(() => tick()?.checked === !was, "ticked");
	expect(ids()).toBe(1);
	await f.reset();
	await start();
	const before = count();
	await fill();
	await press("Save");
	await f.until(() => count() === before + 1, "saved");
	server.barAfter = 404;
	await f.page.click(f.button("Undo"));
	await f.until(() => f.text().includes("Not sure whether that"), "the doubt");
	await f.page.click(f.button("Ask again"));
	await f.until(() => f.text().includes("Taken back"), "the answer");
	expect(count()).toBe(before);
	expect(ids()).toBe(2);
	expect(server.space().view.id).toBe(uuid(1));
});
