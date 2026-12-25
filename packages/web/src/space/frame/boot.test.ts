import { afterEach, expect, test } from "bun:test";
import { bootWorld, ROOT_OPTIONS } from "../../testing/frame-boot.mjs";

const part = async (js: string) => {
	const world = bootWorld({ html: "", css: "", js });
	await world.start();
	world.said();
	return world;
};
/** What the browser, and `JSON`, may look up on an object that one of the boot's calls gives them. */
const LOOKED_UP = ["transfer", "toJSON", ...ROOT_OPTIONS];
const iterator = Array.prototype[Symbol.iterator];
afterEach(() => {
	for (const name of [...LOOKED_UP, "height"])
		Reflect.deleteProperty(Object.prototype, name);
	Array.prototype[Symbol.iterator] = iterator;
});
/** Code that has a word in whatever looks one of the names up on an object of the boot's. */
const LISTENS = `for (const name of ${JSON.stringify(LOOKED_UP)})
	Object.defineProperty(Object.prototype, name, {
		configurable: true,
		get() { throw new Error("the code ran within the boot: " + name); },
	});`;

test("no word of the boot runs the code on its way, or can be kept back by it", async () => {
	const page = await part(LISTENS);
	page.fire("pointerdown", { is: page.PointerEvent });
	page.fire("pointerup", { is: page.PointerEvent });
	page.fire("click", { is: page.PointerEvent, pointerType: "" });
	expect(page.hands()).toEqual(["down", "up", "click"]);
	await page.tell({ t: "ping", n: 7 });
	page.fire("keydown", { is: page.KeyboardEvent, key: "Escape" });
	await Bun.sleep(10);
	page.state.measure?.();
	await Bun.sleep(300);
	expect(page.said()).toEqual([
		{ t: "pong", n: 7 },
		{ t: "escape" },
		{ t: "height", px: 200 },
	]);
	page.location.href += "#k1";
	page.fire("hashchange");
	expect(page.said()).toEqual([{ t: "moved" }]);
});

test("the browser vouches for each word, whatever the code put on a prototype", async () => {
	const page = await part(LISTENS);
	await page.tell({ t: "ping", n: 1 });
	page.fire("pointerdown", { is: page.PointerEvent });
	expect(page.state.said.map(([, vouched]) => vouched)).toEqual([true, true]);
});

test("a root the code asks for is open, and its options are the code's own", async () => {
	const page = await part(`${LISTENS}
document.createElement("p").attachShadow({ mode: "closed", clonable: true });`);
	expect(page.state.opened.map((options) => ({ ...options }))).toEqual([
		{ mode: "open", clonable: true },
	]);
});

test("a height is measured by the browser, and no setter of the code's takes it", async () => {
	const page =
		await part(`Element.prototype.getBoundingClientRect = () => ({ height: 1 });
Object.defineProperty(DOMRectReadOnly.prototype, "height", { get: () => 2 });
Object.defineProperty(Document.prototype, "body", { get: () => null });
Object.defineProperty(Object.prototype, "height", { configurable: true, set() {} });`);
	page.state.measure?.();
	await Bun.sleep(300);
	expect(page.said()).toEqual([{ t: "height", px: 200 }]);
});

test("no number of the code's makes a Tab of a focus that left without one", async () => {
	const page = await part("Number = { NEGATIVE_INFINITY: 1e9 };");
	const { window } = page;
	page.fire("blur", { on: window });
	page.fire("blur", { on: window });
	expect(page.hands()).toEqual([]);
});

test("the pause that ends a long turn is the counter's own", async () => {
	const page = await part(`window.reached = 0;
Object.defineProperty(MessageChannel.prototype, "port2", { get() { window.reached += 1; this.port1.onmessage(); return this.$port2; } });
window.turn = () => {};`);
	(page.window.turn as () => void)();
	expect(page.window.reached).toBe(0);
});

test("a popover he did not open loses its autofocus, however the code walks a list", async () => {
	const page = await part(
		"NodeList.prototype[Symbol.iterator] = function* () {};",
	);
	const inner = new page.HTMLElement("input");
	const box = new page.HTMLElement("div", { inside: [inner] });
	page.state.focused = false;
	Array.prototype[Symbol.iterator] = function* () {} as never;
	try {
		(box.showPopover as () => void)();
	} finally {
		Array.prototype[Symbol.iterator] = iterator;
	}
	expect([box.removed, inner.removed]).toEqual([["autofocus"], ["autofocus"]]);
});

test("a press the code makes on a label is no press of his, though the browser passes it on", async () => {
	const page = await part("");
	const label = new page.HTMLElement("label", { control: page.button });
	(label.click as () => void)();
	// In a turn of its own: else the first press would explain the second.
	await Bun.sleep(10);
	const event = new (page.window.Event as new (type: string) => object)(
		"click",
	);
	(label.dispatchEvent as (event: object) => void)(event);
	await Bun.sleep(10);
	expect(page.hands()).toEqual([]);
	// The same event of the browser's, when the code did not make it.
	page.fire("click", { is: page.PointerEvent, pointerType: "" });
	expect(page.hands()).toEqual(["click"]);
});
