// The Helper's box: no typed word is lost, whatever becomes of the request, the page or the login.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mayLeave } from "../leave.ts";
import { uuid } from "../space-fixture.ts";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";
import { type HelperPage, helperPage } from "./panel-fixture.tsx";

/** "Walk", composed as one writes it in Chinese. */
const WALK = "\u6563\u6b65";

let f: HelperPage;
let b: BuilderServer;
beforeAll(async () => {
	f = await helperPage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const open = async (over = builderServer()) => {
	b = over;
	await f.start({ over });
	await f.enter();
};
const box = () => f.box()?.value;
const under = () => f.find(".space-tell .space-told")?.textContent;
const ids = () => new Set(b.asks().map(({ requestId }) => requestId)).size;

test("words not sent outlast the panel, a reload and another Space, each talk its own", async () => {
	const over = builderServer([{ name: "Health" }, { name: "Reading" }]);
	await open(over);
	await f.type(".space-helper textarea", "half a thought");
	await f.press("Put the Helper away");
	await f.enter();
	expect(box()).toBe("half a thought");
	await f.start({ over, at: uuid(2) });
	await f.enter();
	expect(box()).toBe("");
	await f.start({ over });
	await f.enter();
	expect(box()).toBe("half a thought");
	expect(b.asks()).toEqual([]);
});

test("the box is emptied when the words are taken and not before; what he types meanwhile stays", async () => {
	await open();
	let go = () => {};
	b.server.hold = new Promise((resolve) => {
		go = resolve;
	});
	await f.type(".space-helper textarea", "A page for my walks");
	await f.press("Send");
	expect(box()).toBe("A page for my walks");
	await f.type(".space-helper textarea", "A page for my walks and one more");
	b.server.hold = undefined;
	go();
	await f.wait("Thinking of a way");
	expect(box()).toBe("and one more");
	expect(b.asks()).toHaveLength(1);
});

test("while it works he goes on typing, nothing is sent by itself, and a press says to wait", async () => {
	await open();
	await f.tell("A page for my walks");
	await f.tell("And a chart");
	expect(under()).toBe("Wait until this step is done, then send it.");
	expect(box()).toBe("And a chart");
	expect(b.asks()).toHaveLength(1);
	b.draw();
	await f.told();
	expect(under()).toBe("");
	expect(box()).toBe("And a chart");
	expect(b.asks()).toHaveLength(1);
	await f.press("Send");
	await f.settle(5);
	expect(b.asks()).toHaveLength(2);
	expect(box()).toBe("");
});

test("words that were never heard keep their request, also over a reload, and are asked once", async () => {
	const over = builderServer();
	await open(over);
	over.server.down = true;
	await f.tell("A page for my walks");
	expect(under()).toBe("No answer came. Press again: it is never done twice.");
	expect(box()).toBe("A page for my walks");
	over.server.down = false;
	await f.start({ over });
	await f.enter();
	expect(box()).toBe("A page for my walks");
	expect(under()).toContain("No answer came.");
	over.server.lose = 1;
	await f.press("Send");
	await f.until(() => box() === "", "taken");
	expect(over.rows(uuid(1)).filter(({ kind }) => kind === "me")).toHaveLength(
		1,
	);
	expect(ids()).toBe(1);
	expect(under()).toBe("");
});

test("after a lost answer other words are another request, and the first ones are not asked twice", async () => {
	await open();
	b.server.lose = 1;
	b.server.hold = undefined;
	await f.type(".space-helper textarea", "A page for my walks");
	// The rows cannot be read either, so it stays in doubt.
	const { more } = b.server;
	let deaf = false;
	b.server.more = (method, ...rest) => {
		if (deaf && method === "GET") throw new TypeError("offline");
		if (method === "POST") deaf = true;
		return more?.(method, ...rest);
	};
	await f.press("Send");
	await f.settle(5);
	expect(under()).toContain("No answer came.");
	await f.type(".space-helper textarea", "A page for my walks, please");
	deaf = false;
	b.server.more = more;
	await f.press("Send");
	await f.settle(20);
	// It had arrived: what he added is still his, and waits.
	expect(b.asks().map(({ text }) => text)).toEqual(["A page for my walks"]);
	expect(box()).toBe(", please");
});

for (const [code, says] of [
	["too_often", "That was a lot within an hour. Send it again a little later."],
	["busy", "Wait until this step is done, then send it."],
	["archived", "This Space is archived, so it cannot be changed."],
	["bad_request", "That could not be read. Say it in other words."],
	["reused", "That did not arrive. Send it again."],
] as const)
	test(`refused as ${code}, the words stay with a reason in plain words`, async () => {
		await open();
		b.refuse(code);
		await f.tell("A page for my walks");
		expect(under()).toBe(says);
		expect(box()).toBe("A page for my walks");
		await f.press("Send");
		await f.settle(5);
		expect(box()).toBe("");
		expect(ids()).toBe(2);
	});

test("more than it takes is not sent, and says how much it takes", async () => {
	await open();
	await f.tell("a".repeat(2001));
	expect(under()).toBe("That is too long. It takes at most 2000 characters.");
	expect(b.asks()).toEqual([]);
	expect(box()).toHaveLength(2001);
});

test("a logout asks before words he wrote to the Helper go; another login never sees them", async () => {
	const over = builderServer();
	await open(over);
	expect(await mayLeave(f.book)).toBe(true);
	await f.type(".space-helper textarea", "half a thought");
	expect(f.book.unsaved()).toBe(1);
	await f.start({ over, owner: "someone" });
	expect(f.book.unsaved()).toBe(0);
	await f.enter();
	expect(box()).toBe("");
	expect(JSON.stringify({ ...localStorage })).not.toContain("half a thought");
});

test("a word being composed is left alone by what arrives, and Enter in it sends nothing", async () => {
	await open();
	const area = f.box();
	await f.page.act(() => {
		area?.dispatchEvent(
			new CompositionEvent("compositionstart", { bubbles: true }),
		);
	});
	await f.type(".space-helper textarea", WALK);
	await f.key(area, "Enter", { isComposing: true });
	expect(b.asks()).toEqual([]);
	b.ask("From another page");
	b.draw();
	await f.told();
	expect(f.box() === area).toBe(true);
	expect(box()).toBe(WALK);
	await f.page.act(() => {
		area?.dispatchEvent(
			new CompositionEvent("compositionend", { bubbles: true }),
		);
	});
	await f.key(area, "Enter", { shiftKey: true });
	expect(b.asks()).toEqual([]);
	await f.key(area, "Enter");
	await f.settle(5);
	expect(b.asks().map(({ text }) => text)).toEqual([WALK]);
});

test("an example goes into the box, where he can change it, and is sent by him", async () => {
	b = builderServer([{ name: "Health" }]);
	await f.start({ over: b, at: null });
	await f.enter(".space-new");
	await f.press("Plan what I read, and tick off each chapter");
	expect(box()).toBe("Plan what I read, and tick off each chapter");
	expect(b.asks()).toEqual([]);
	await f.press("Send");
	await f.settle(5);
	expect(b.asks()).toMatchObject([
		{ text: "Plan what I read, and tick off each chapter" },
	]);
	expect(b.asks()[0]).not.toHaveProperty("space");
});

test("words written about a Space elsewhere join those that come with the talk it is made in", async () => {
	b = builderServer();
	await f.start({ over: b, at: null });
	await f.enter(".space-new");
	await f.tell("Something for my walks");
	b.draw({}, "new");
	const made = b.live("new");
	// Another page of this login was faster, and he wrote there.
	f.book.device.put(`${made}/talk`, { text: "from the other page" });
	await f.type(".space-helper textarea", "half a thought");
	await f.told(null);
	expect(f.book.talks.of(made).text).toBe(
		"half a thought\nfrom the other page",
	);
	expect(f.book.device.get("new/talk")).toBeNull();
	expect(f.book.unsaved()).toBe(1);
});
