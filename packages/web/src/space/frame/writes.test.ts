import { afterEach, expect, test } from "bun:test";
import {
	answer,
	arrive,
	type HostSetup,
	hostSetup,
	savedOf,
} from "../../testing/frame-host.ts";
import type { FromFrame } from "../frame-protocol.ts";
import { HAND_LIMITS } from "./hands.ts";
import { REFUSED, type WriteAnswer } from "./writes.ts";

const parts: { close(): void }[] = [];
async function setup(world?: HostSetup) {
	const made = await hostSetup(world);
	parts.push(made.part);
	const frame = made.open();
	/** The numbers of the writes that were answered with this sentence. */
	const refused = (say: string) =>
		frame.got.flatMap((message) =>
			message.t === "done" && message.say === say ? [message.id] : [],
		);
	return { ...made, ...frame, refused };
}
afterEach(() => {
	for (const part of parts.splice(0)) part.close();
});

const add = (id: number, kind = "kg"): FromFrame => ({
	t: "add",
	id,
	kind,
	vals: { kg: 71 },
});
const change = (id: number, record = "r1", kg = 70): FromFrame => ({
	t: "change",
	id,
	record,
	version: 1,
	vals: { kg },
});

test("one press is good for one write, and what was saved is told to the page", async () => {
	const page = await setup();
	await page.send(add(1));
	expect(page.refused(REFUSED.press)).toEqual([1]);
	await page.press();
	await page.send(add(2), add(3), add(4));
	await page.send(add(5));
	expect(page.seen.writes).toEqual([
		{ do: "add", kind: "kg", vals: { kg: 71 } },
	]);
	expect(page.seen.added).toEqual([
		savedOf({ do: "add", kind: "kg", vals: { kg: 71 } }),
	]);
	expect(page.seen.confirms).toEqual([]);
	expect(page.refused(REFUSED.busy)).toEqual([3, 4]);
	expect(page.refused(REFUSED.press)).toEqual([1, 5]);
	// The part learns that it was saved, and no more than that.
	expect(page.got).toContainEqual({ t: "done", id: 2, ok: true });
	await page.press();
	await page.send(add(6));
	expect(page.seen.writes).toHaveLength(2);
});

test("a refused write takes the press with it, whatever it was refused for", async () => {
	const page = await setup({
		write: async () => ({ ok: false, say: "It is too high." }),
	});
	for (const [n, wrong] of [
		add(1, "bp"),
		change(2, "r2"),
		change(3, "r1", 71),
		add(4),
	].entries()) {
		await page.press();
		await page.send(wrong);
		await page.send(add(10 + n));
	}
	expect(page.refused(REFUSED.press)).toEqual([10, 11, 12, 13]);
	expect(page.refused(REFUSED.kind)).toEqual([1, 2]);
	expect(page.refused(REFUSED.same)).toEqual([3]);
	expect(page.refused("It is too high.")).toEqual([4]);
	expect(page.seen.writes).toHaveLength(1);
	expect(page.seen.added).toEqual([]);
});

test("neither time nor the browser's own word make a second press of one", async () => {
	const page = await setup();
	await page.press();
	page.clock.pass(HAND_LIMITS.pressMs);
	await page.send(add(1));
	// The browser says of each that somebody is active, as it does for five seconds after a letter.
	await page.send(add(2));
	await page.did("down");
	await page.send(add(3));
	expect(page.refused(REFUSED.press)).toEqual([1, 2, 3]);
	expect(page.seen.writes).toEqual([]);
});

test("a press is one only with the browser's word for it, and with the focus in the part", async () => {
	const page = await setup();
	let id = 0;
	const tried = async () => {
		await page.press();
		id += 1;
		await page.send(add(id));
		return page.seen.writes.length;
	};
	for (const active of [false, null]) {
		page.state.active = active;
		expect(await tried()).toBe(0);
	}
	page.state.active = true;
	page.state.pressed = false;
	expect(await tried()).toBe(0);
	page.state.pressed = true;
	page.page.document.activeElement = {};
	expect(await tried()).toBe(0);
	page.page.document.activeElement = page.frame;
	expect(await tried()).toBe(1);
});

test("the code cannot speak for the boot: a wrong name ends the part", async () => {
	const page = await setup();
	await page.send({ t: "hand", hand: "0".repeat(36), did: "up" }, add(1));
	expect(page.seen.ends).toEqual(["message"]);
	expect(page.seen.writes).toEqual([]);
});

test("one write at a time; one that failed frees the place for the next", async () => {
	let answerIt: (answer: WriteAnswer) => void = () => undefined;
	const page = await setup({
		write: () =>
			new Promise((resolve) => {
				answerIt = resolve;
			}),
	});
	await page.press();
	await page.send(add(1));
	await page.press();
	await page.send(add(2));
	expect(page.refused(REFUSED.busy)).toEqual([2]);
	answerIt({ ok: false, say: "It is too high." });
	await arrive();
	expect(page.refused("It is too high.")).toEqual([1]);

	const lost = await setup({
		write: () => Promise.reject(new Error("no network")),
	});
	for (const id of [1, 2]) {
		await lost.press();
		await lost.send(add(id));
	}
	expect(lost.got).toEqual([
		{ t: "done", id: 1, ok: false },
		{ t: "done", id: 2, ok: false },
	]);
});

test("a change is asked about first, with the values the page has and not the part's", async () => {
	let say: (yes: boolean) => void = () => undefined;
	const page = await setup({
		confirm: () =>
			new Promise((resolve) => {
				say = resolve;
			}),
	});
	const asked = { t: "change", id: 1, record: "r1", version: 1 } as const;
	const vals = { kg: 0, note: "new" };
	await page.send({ ...asked, vals });
	expect(page.refused(REFUSED.press)).toEqual([1]);
	expect(page.seen.confirms).toEqual([]);
	await page.press();
	await page.send({ ...asked, id: 2, vals });
	expect(page.seen.confirms).toEqual([
		{
			kind: "kg",
			record: "r1",
			at: "2026-12-01T08:00:00Z",
			when: "Dec 1",
			text: "71",
			before: { kg: 71 },
			after: { kg: 0, note: "new" },
		},
	]);
	expect(page.seen.writes).toEqual([]);
	// Nothing else is saved while he is asked, and no press of his is kept for later.
	await page.press();
	await page.send(add(3));
	expect(page.refused(REFUSED.busy)).toEqual([3]);
	say(true);
	await arrive();
	expect(page.seen.writes).toEqual([
		{ do: "change", record: "r1", version: 1, vals: { kg: 0, note: "new" } },
	]);
	expect(page.seen.added).toEqual([]);
});

test("without his yes a change is not made, and none after the part is over", async () => {
	let yes: unknown = false;
	let work = async () => {};
	const page = await setup({
		confirm: async () => {
			await work();
			return yes as boolean;
		},
	});
	for (yes of [false, undefined, "true", 1]) {
		await page.press();
		await page.send(change(1));
	}
	expect(page.seen.confirms).toHaveLength(4);
	expect(page.refused(REFUSED.no)).toHaveLength(4);
	work = () => Promise.reject(new Error("the sheet is gone"));
	await page.press();
	await page.send(change(2));
	yes = true;
	work = async () => page.load();
	await page.press();
	await page.send(change(3));
	expect(page.seen.ends).toEqual(["moved"]);
	expect(page.seen.writes).toEqual([]);
});

test("only a record the part was shown is changed, and only as it was shown", async () => {
	const page = await setup();
	const tried = async (message: FromFrame) => {
		await page.press();
		await page.send(message);
	};
	await tried({ ...change(1), version: 2 } as FromFrame);
	expect(page.refused(REFUSED.stale)).toEqual([1]);
	page.part.data({ bp_all: answer("r3", "bp") });
	await tried(change(2));
	await tried(change(3, "r3"));
	expect(page.refused(REFUSED.kind)).toEqual([2, 3]);
	expect(page.seen.confirms).toEqual([]);
	expect(page.seen.writes).toEqual([]);
});

test("a press on a part that has just moved counts for nothing", async () => {
	const page = await setup();
	const neighbour = await setup();
	/** The neighbour above grows, and pushes this part down. */
	const push = async (px: number) => {
		await neighbour.send({ t: "height", px });
		page.state.top += 50;
	};
	await push(200);
	await page.press();
	await page.send(add(1));
	expect(page.refused(REFUSED.moved)).toEqual([1]);
	page.clock.pass(HAND_LIMITS.aimMs);
	await page.press();
	await page.send(add(2));
	expect(page.seen.writes).toHaveLength(1);

	// It counts where the finger came down, not where it left.
	await push(300);
	await page.did("down");
	page.clock.pass(HAND_LIMITS.aimMs);
	await page.did("up");
	await page.send(add(3));
	expect(page.refused(REFUSED.moved)).toEqual([1, 3]);

	// A height that moved nothing, and one that is no new one, are no harm.
	await page.send({ t: "height", px: 400 });
	await page.press();
	await page.send(add(4));
	page.clock.pass(HAND_LIMITS.aimMs);
	await neighbour.send({ t: "height", px: 300 });
	page.state.top += 50;
	await page.press();
	await page.send(add(5));
	expect(page.seen.writes).toHaveLength(3);
});

const field = { tagName: "INPUT" };
/** The focus leaves something on the page, and the browser finds it in the part. */
function takeFocus(page: Awaited<ReturnType<typeof setup>>) {
	page.happen("focusin", { target: field });
	page.page.document.activeElement = field;
	return (from: object = field) => {
		page.page.document.activeElement = page.frame;
		page.happen("focusout", { target: from });
	};
}

test("keys typed beside the part save nothing, and a part that takes them is over", async () => {
	const page = await setup();
	// He pressed in the part a moment ago, and is back in the page's own field.
	await page.press();
	const steal = takeFocus(page);
	steal();
	for (const id of [1, 2, 3]) {
		await page.did("key");
		await page.send(add(id));
	}
	expect(page.seen.writes).toEqual([]);
	expect(page.seen.ends).toEqual([]);
	page.clock.pass(HAND_LIMITS.lateMs);
	expect(page.seen.ends).toEqual(["focus"]);
	expect(page.listening()).toBe(0);
});

test("he goes into the part by Tab, by a press, from another part, or from the page's own question", async () => {
	const settle = (page: Awaited<ReturnType<typeof setup>>) => {
		page.clock.pass(HAND_LIMITS.lateMs);
		return page.seen.ends;
	};
	const tab = await setup();
	const byTab = takeFocus(tab);
	tab.happen("keydown", { key: "Tab" });
	byTab();
	expect(settle(tab)).toEqual([]);

	// The word of the press may come after the focus did.
	const pointer = await setup();
	takeFocus(pointer)();
	await pointer.did("down");
	expect(settle(pointer)).toEqual([]);

	// The part was busy when he pressed in it. That explains the focus, and saves nothing.
	const slow = await setup();
	takeFocus(slow)();
	await slow.did("late", "up");
	await slow.send(add(1));
	await slow.did("key");
	await slow.send(add(2));
	expect(settle(slow)).toEqual([]);
	expect(slow.refused(REFUSED.press)).toEqual([1, 2]);
	await slow.press();
	await slow.did("key");
	await slow.send(add(3));
	expect(slow.seen.writes).toHaveLength(1);

	const across = await setup();
	takeFocus(across)({ tagName: "IFRAME" });
	expect(settle(across)).toEqual([]);

	const elsewhere = await setup();
	takeFocus(elsewhere)();
	elsewhere.page.document.activeElement = field;
	expect(settle(elsewhere)).toEqual([]);

	let sheet = () => {};
	const asked = await setup({
		confirm: async () => {
			sheet();
			return false;
		},
	});
	sheet = () => takeFocus(asked)({ tagName: "BUTTON" });
	await asked.press();
	await asked.send(change(1));
	expect(asked.seen.confirms).toHaveLength(1);
	expect(settle(asked)).toEqual([]);

	// A Tab is good for one step: this one led to the field.
	const spent = await setup();
	spent.happen("keydown", { key: "Tab" });
	takeFocus(spent)();
	expect(settle(spent)).toEqual(["focus"]);
});
