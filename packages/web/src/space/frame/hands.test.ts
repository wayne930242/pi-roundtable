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

/** Two parts of one page, and what the page and the focus do to both. */
async function pair() {
	const [one, two] = [await setup(), await setup()];
	const both = [one, two];
	return {
		one,
		two,
		/** The focus stands there now, for the whole page. */
		focus(on: unknown) {
			for (const { page } of both) page.document.activeElement = on;
		},
		happen(type: string, event: object) {
			for (const page of both) page.happen(type, event);
		},
		pass(ms: number) {
			for (const { clock } of both) clock.pass(ms);
		},
	};
}
const button = { tagName: "BUTTON" };

test("a press on a field of the page counts like a letter: a part that takes the focus then is over", async () => {
	const page = await setup();
	await page.press();
	page.happen("pointerdown", { target: field });
	inField(page);
	comesIn(page);
	expect(await page.key()).toBe(false);
	expect(page.settle()).toEqual(["focus"]);

	// The press was on the words beside the field, and the field has the focus by it.
	const label = await setup();
	label.happen("pointerdown", { target: { tagName: "LABEL" } });
	inField(label);
	comesIn(label);
	expect(label.settle()).toEqual(["focus"]);
	const words = await setup();
	words.happen("pointerdown", { target: ground });
	comesIn(words, { tagName: "DIV", isContentEditable: true });
	expect(words.settle()).toEqual(["focus"]);
});

test("a press on the page is no reason to end a part he then goes to, nor one on a button", async () => {
	const pressed = await setup();
	pressed.happen("pointerdown", { target: field });
	inField(pressed);
	comesIn(pressed);
	await pressed.did("down");
	expect(pressed.settle()).toEqual([]);

	const tab = await setup();
	tab.happen("pointerdown", { target: field });
	inField(tab);
	types(tab, "Tab");
	comesIn(tab);
	expect(tab.settle()).toEqual([]);

	const late = await setup();
	late.happen("pointerdown", { target: field });
	inField(late);
	late.clock.pass(HAND_LIMITS.typedMs);
	comesIn(late);
	expect(late.settle()).toEqual([]);

	const other = await setup();
	other.happen("pointerdown", { target: button });
	other.page.document.activeElement = button;
	comesIn(other, button);
	expect(other.settle()).toEqual([]);
});

test("a part that takes the focus while he types in another is over, and the other goes on", async () => {
	const { one, two, focus } = await pair();
	await two.press();
	focus(one.frame);
	await two.did("lost");
	expect(await one.key()).toBe(false);
	expect(one.settle()).toEqual(["focus"]);
	expect(two.settle()).toEqual([]);
});

test("a focus that leaves a part he types in for the page, or for a part he presses in, ends nothing", async () => {
	const gone = await pair();
	await gone.two.press();
	gone.focus(field);
	await gone.two.did("lost");
	gone.pass(HAND_LIMITS.lateMs);
	expect([gone.one.seen.ends, gone.two.seen.ends]).toEqual([[], []]);

	// The two words come from two frames, in either order.
	for (const first of ["down", "lost"]) {
		const { one, two, focus } = await pair();
		await two.press();
		focus(one.frame);
		if (first === "down") await one.press();
		await two.did("lost");
		if (first === "lost") await one.press();
		expect(await one.saves()).toBe(true);
		expect(one.settle()).toEqual([]);
		expect(await one.key()).toBe(true);
	}
});

test("a Tab that led to something on the page leads into no part", async () => {
	// From part to field, and the word of it comes after the focus is there.
	const { one, two, focus, happen, pass } = await pair();
	await two.press();
	focus(field);
	happen("focusin", { target: field });
	await two.did("tab");
	focus(one.frame);
	happen("focusout", { target: field });
	expect(await one.key()).toBe(false);
	pass(HAND_LIMITS.lateMs);
	expect(await one.key()).toBe(false);

	// The field keeps the focus, so no event tells of it.
	const stays = await setup();
	stays.page.document.activeElement = field;
	types(stays, "Tab");
	stays.clock.pass(1);
	comesIn(stays);
	expect(await stays.key()).toBe(false);
	stays.settle();
	expect(await stays.key()).toBe(false);

	// It led out of the page. What takes the focus later did not come by it.
	const out = await setup();
	out.page.document.activeElement = null;
	types(out, "Tab");
	out.settle();
	out.page.document.activeElement = out.frame;
	expect(await out.key()).toBe(false);
});

test("a Tab that the page keeps for itself leads nowhere, and explains nothing", async () => {
	const page = await setup();
	inField(page);
	types(page);
	page.happen("keydown", { key: "Tab", defaultPrevented: true });
	comesIn(page);
	expect(await page.key()).toBe(false);
	expect(page.settle()).toEqual(["focus"]);

	const quiet = await setup();
	quiet.page.document.activeElement = null;
	quiet.happen("keydown", { key: "Tab", defaultPrevented: true });
	quiet.page.document.activeElement = quiet.frame;
	quiet.settle();
	expect(await quiet.key()).toBe(false);
});

test("a page that keeps the focus after its question has not led him back", async () => {
	let sheet = () => {};
	const page = await setup({
		confirm: async () => {
			sheet();
			return false;
		},
	});
	sheet = () => inField(page);
	await page.press();
	const vals = { kg: 70 };
	await page.send({ t: "change", id: 90, record: "r1", version: 1, vals });
	await Bun.sleep(10);
	expect(page.seen.confirms).toHaveLength(1);
	comesIn(page);
	expect(await page.key()).toBe(false);
	page.settle();
	expect(await page.key()).toBe(false);
});
