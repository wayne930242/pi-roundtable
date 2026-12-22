import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { leaves } from "./lib/back-swipe.ts";
import {
	type SteadyFixture,
	scribe,
	steadyFixture,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const room = `.room[data-room="${scribe.key}"]`;
const pane = () => f.shown(".steady-pane[data-detail]");
const list = () => f.find('.steady-pane[data-pane="tasks"]');
const open = async () => {
	await f.boot({ width: 390, path: "/app/tasks" });
	await f.shown(".task-index .task-row");
	await f.go("room", scribe.key);
	return f.shown(`${room} [data-mid]`, "Answer from scribe");
};
const touch = (
	node: Element,
	type: string,
	clientX: number,
	clientY = 380,
	pointerId = 1,
) =>
	f.page.act(() => {
		node.dispatchEvent(
			new PointerEvent(type, {
				pointerType: "touch",
				pointerId,
				bubbles: true,
				clientX,
				clientY,
			}),
		);
	});
const swipe = async (node: Element, from = 40, to = 260, y = 380) => {
	await touch(node, "pointerdown", from);
	await touch(node, "pointermove", (from + to) / 2, (380 + y) / 2);
	await touch(node, "pointermove", to, y);
	await touch(node, "pointerup", to, y);
};
const settled = () => f.page.act(() => Bun.sleep(250));
const at = () => window.location.pathname;
const here = `/app/room/${encodeURIComponent(scribe.key)}`;

test("a page follows the finger over the list it was opened from, and leaves when it is let go", async () => {
	const message = await open();
	await touch(message, "pointerdown", 40);
	await touch(message, "pointermove", 160);
	expect((await pane()).style.transform).toBe("translate3d(120px, 0, 0)");
	expect(list()?.dataset.under).toBe("");
	expect(at()).toBe(here);
	await touch(message, "pointermove", 260);
	await touch(message, "pointerup", 260);
	await settled();
	expect(at()).toBe("/app/tasks");
	expect(list()?.hasAttribute("inert")).toBe(false);
	expect(list()?.dataset.under).toBeUndefined();
	// The room stays as it was behind the list, in its own place again.
	const left = f.find(room)?.closest<HTMLElement>(".steady-pane");
	expect(left?.style.transform).toBe("");
	expect(left?.hasAttribute("inert")).toBe(true);
});

test("a short pull, a second finger and a lost touch put the page back", async () => {
	const message = await open();
	const back = async () => {
		await settled();
		expect(at()).toBe(here);
		expect((await pane()).style.transform).toBe("");
		expect(list()?.dataset.under).toBeUndefined();
	};
	await touch(message, "pointerdown", 40);
	await touch(message, "pointermove", 110);
	await f.page.act(() => Bun.sleep(130));
	await touch(message, "pointerup", 110);
	await back();
	await touch(message, "pointerdown", 40);
	await touch(message, "pointermove", 260);
	await touch(message, "pointerdown", 90, 380, 2);
	await touch(message, "pointerup", 260);
	await back();
	await touch(message, "pointerdown", 40);
	await touch(message, "pointermove", 260);
	await touch(message, "pointercancel", 260);
	await back();
});

test("a scroll, a field, selected text and what scrolls sideways keep their touches", async () => {
	const message = await open();
	await swipe(message, 40, 120, 640);
	await swipe(message, 260, 40);
	await swipe(await f.shown(`${room} .composer textarea`));
	const wide = document.createElement("pre");
	wide.style.overflowX = "auto";
	Object.defineProperties(wide, {
		scrollWidth: { value: 900 },
		clientWidth: { value: 300 },
	});
	message.append(wide);
	await swipe(wide);
	const selection = window.getSelection();
	selection?.selectAllChildren(message);
	expect(selection?.isCollapsed).toBe(false);
	await swipe(message);
	selection?.removeAllRanges();
	await settled();
	expect(at()).toBe(here);
	expect((await pane()).style.transform).toBe("");
	wide.remove();
	await swipe(message);
	await settled();
	expect(at()).toBe("/app/tasks");
});

test("a root and a wide screen have nothing to swipe back to", async () => {
	await f.boot({ width: 390, path: "/app/tasks" });
	await swipe(await f.shown(".task-index .task-row"));
	await settled();
	expect(at()).toBe("/app/tasks");
	await f.resize(1440);
	await f.go("room", scribe.key);
	await swipe(await f.shown(`${room} [data-mid]`));
	await settled();
	expect(at()).toBe(here);
});

test("a page leaves past the distance, or sooner at speed", () => {
	expect(leaves(111, 0)).toBe(true);
	expect(leaves(110, 0)).toBe(false);
	expect(leaves(31, 0.56)).toBe(true);
	expect(leaves(30, 2)).toBe(false);
	expect(leaves(80, 0.5)).toBe(false);
});
