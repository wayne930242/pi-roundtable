import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { watchScreenKeys } from "./lib/screen-keys.ts";

let page: TestPage;
let keys: ReturnType<typeof watchScreenKeys>;
let field: HTMLTextAreaElement;
beforeAll(async () => {
	page = await openPage();
});
afterEach(() => {
	keys.stop();
	field.remove();
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});

const said = () => document.documentElement.dataset.keys;

function start() {
	field = document.createElement("textarea");
	document.body.append(field);
	keys = watchScreenKeys();
	keys.sized(390, 800);
}

test("a keyboard put away over a field that keeps the focus is said, until it rises again or the focus moves", () => {
	start();
	field.focus();
	keys.sized(390, 480);
	expect(said()).toBeUndefined();
	keys.sized(390, 800);
	expect(document.activeElement).toBe(field);
	expect(said()).toBe("away");
	// The same field pressed again raises it without a new focus.
	keys.sized(390, 480);
	expect(said()).toBeUndefined();
	keys.sized(390, 800);
	expect(said()).toBe("away");
	field.blur();
	expect(said()).toBeUndefined();
});

test("a browser's bar, a keyboard that never took room, and one that left with the focus say nothing", () => {
	start();
	field.focus();
	keys.sized(390, 744);
	keys.sized(390, 800);
	expect(said()).toBeUndefined();
	keys.sized(390, 480);
	field.blur();
	keys.sized(390, 800);
	expect(said()).toBeUndefined();
});

test("a phone turned while the keyboard is up says it once the keyboard is gone", () => {
	start();
	field.focus();
	keys.sized(390, 480);
	keys.sized(800, 200);
	expect(said()).toBeUndefined();
	keys.sized(800, 390);
	expect(said()).toBe("away");
});
