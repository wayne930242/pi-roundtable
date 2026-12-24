import { afterEach, expect, test } from "bun:test";
import { hostSetup } from "../../testing/frame-host.ts";
import type { FromFrame } from "../frame-protocol.ts";
import { HAND_LIMITS } from "./hands.ts";
import { REFUSED } from "./writes.ts";

const parts: { close(): void }[] = [];
async function setup(world?: Parameters<typeof hostSetup>[0]) {
	const made = await hostSetup(world);
	parts.push(made.part);
	const frame = made.open();
	let id = 0;
	return {
		...made,
		...frame,
		/** Whether the part may save now. */
		async saves() {
			id += 1;
			const before = made.seen.writes.length;
			await frame.send({ t: "add", id, kind: "kg", vals: { kg: 71 } });
			return made.seen.writes.length > before;
		},
		/** Presses the control that has the focus with a key, and answers whether that saved. */
		async key() {
			await frame.did("key");
			return this.saves();
		},
		refused: () =>
			frame.got.flatMap((message) =>
				message.t === "done" && message.say ? [message.say] : [],
			),
		/** Long enough for the page to know who led the focus here. */
		settle() {
			made.clock.pass(HAND_LIMITS.lateMs);
			return made.seen.ends;
		},
	};
}
type Page = Awaited<ReturnType<typeof setup>>;
afterEach(() => {
	for (const part of parts.splice(0)) part.close();
});

const field = { tagName: "INPUT" };
const ground = { tagName: "H1" };
/** He is in a field of the page. */
function inField(page: Page) {
	page.happen("focusin", { target: field });
	page.page.document.activeElement = field;
}
const types = (page: Page, key = "a") => page.happen("keydown", { key });
/** The focus leaves something on the page, and the browser finds it in the part. */
function comesIn(page: Page, from: object = field) {
	page.page.document.activeElement = page.frame;
	page.happen("focusout", { target: from });
}

test("keys typed beside the part save nothing, and a part that takes them is over", async () => {
	const page = await setup();
	// He pressed in the part a moment ago, and is back in the page's own field.
	await page.press();
	inField(page);
	types(page);
	comesIn(page);
	for (let n = 0; n < 3; n += 1) expect(await page.key()).toBe(false);
	expect(page.seen.ends).toEqual([]);
	expect(page.settle()).toEqual(["focus"]);
	expect(page.listening()).toBe(0);
});

test("he goes into the part by Tab, by a press, or from the page's own question", async () => {
	const tab = await setup();
	inField(tab);
	types(tab);
	types(tab, "Tab");
	comesIn(tab);
	expect(await tab.key()).toBe(true);
	expect(tab.settle()).toEqual([]);
	tab.clock.pass(HAND_LIMITS.pressMs);
	expect(await tab.key()).toBe(true);

	// The word of the press may come after the focus did.
	const pointer = await setup();
	inField(pointer);
	types(pointer);
	comesIn(pointer);
	await pointer.did("down");
	expect(pointer.settle()).toEqual([]);

	// The part was busy when he pressed in it. That explains the focus, and saves nothing.
	const slow = await setup();
	inField(slow);
	types(slow);
	comesIn(slow);
	await slow.did("late", "up");
	expect(await slow.saves()).toBe(false);
	expect(await slow.key()).toBe(false);
	expect(slow.settle()).toEqual([]);
	expect(slow.refused()).toEqual([REFUSED.press, REFUSED.press]);
	await slow.press();
	expect(await slow.key()).toBe(true);

	const elsewhere = await setup();
	inField(elsewhere);
	types(elsewhere);
	comesIn(elsewhere);
	elsewhere.page.document.activeElement = field;
	expect(elsewhere.settle()).toEqual([]);

	// A Tab is good for one step: this one led to the field.
	const spent = await setup();
	types(spent, "Tab");
	inField(spent);
	types(spent);
	comesIn(spent);
	expect(spent.settle()).toEqual(["focus"]);
});

test("while the page asks him something no key of the part counts, and afterwards he is back in it", async () => {
	let sheet = async () => {};
	const page = await setup({
		confirm: async () => {
			await sheet();
			return false;
		},
	});
	sheet = async () => {
		const button = { tagName: "BUTTON" };
		page.happen("focusin", { target: button });
		page.page.document.activeElement = button;
		types(page, "Enter");
		comesIn(page, button);
		await page.did("key");
	};
	await page.press();
	const vals = { kg: 70 };
	const change: FromFrame = {
		t: "change",
		id: 90,
		record: "r1",
		version: 1,
		vals,
	};
	await page.send(change);
	await Bun.sleep(10);
	expect(page.seen.confirms).toHaveLength(1);
	expect(page.refused()).toEqual([REFUSED.no]);
	// The key that came while the question stood is no press kept for later.
	expect(await page.saves()).toBe(false);
	expect(await page.key()).toBe(true);
	expect(page.settle()).toEqual([]);
	expect(await page.key()).toBe(true);
});

test("no key counts in a part he was never in, or left for the page's blank ground", async () => {
	const fresh = await setup();
	expect(await fresh.key()).toBe(false);

	const page = await setup();
	await page.press();
	expect(await page.saves()).toBe(true);
	expect(await page.key()).toBe(true);
	page.page.document.activeElement = null;
	page.happen("pointerdown", { target: ground });
	page.clock.pass(2_000);
	// Nothing on the page had the focus, so nothing there loses it.
	page.page.document.activeElement = page.frame;
	expect(await page.key()).toBe(false);
	page.clock.pass(2_000);
	expect(await page.key()).toBe(false);
	expect(page.seen.ends).toEqual([]);
	// From the blank ground a Tab may lead into the part as well.
	page.page.document.activeElement = null;
	types(page, "Tab");
	page.page.document.activeElement = page.frame;
	page.settle();
	expect(await page.key()).toBe(true);
});

test("no key counts in a part while he is in another, until he comes over", async () => {
	const page = await setup();
	const other = await setup();
	await page.press();
	expect(await page.saves()).toBe(true);
	await other.press();
	// The code of the first takes the focus: no word of the page's tells of it.
	expect(await page.key()).toBe(false);
	page.clock.pass(2_000);
	expect(await page.key()).toBe(false);
	// The other one's boot saw a Tab that left it.
	await other.did("tab");
	expect(await page.key()).toBe(true);
	page.settle();
	expect(await page.key()).toBe(true);
	// And back: the first is left by it.
	await page.did("tab");
	expect(await page.key()).toBe(false);
	// A Tab that led from the page into the other part.
	const frames = [page, other];
	for (const one of frames) {
		types(one, "Tab");
		one.page.document.activeElement = other.frame;
	}
	for (const one of frames) one.clock.pass(1);
	page.page.document.activeElement = page.frame;
	expect(await page.key()).toBe(false);
	page.settle();
	expect(await page.key()).toBe(false);
});

test("a reader of the screen moves the focus and presses without a pointer or a key", async () => {
	const page = await setup();
	inField(page);
	types(page);
	page.clock.pass(HAND_LIMITS.typedMs);
	// The keys that command the reader are no words of his.
	for (const key of ["Control", "Alt", "Shift", "Meta", "CapsLock"])
		types(page, key);
	comesIn(page);
	expect(page.settle()).toEqual([]);
	// The focus came in without him, for all the page knows: no key counts yet.
	expect(await page.key()).toBe(false);
	await page.did("click");
	expect(await page.saves()).toBe(true);
	expect(await page.saves()).toBe(false);
	expect(await page.key()).toBe(true);

	// What it presses need not have the focus, nor stand where it stood.
	const other = await setup();
	other.page.document.activeElement = field;
	await other.did("click");
	expect(await other.saves()).toBe(true);
	// The browser's own word is still needed.
	other.state.active = false;
	await other.did("click");
	expect(await other.saves()).toBe(false);
});
