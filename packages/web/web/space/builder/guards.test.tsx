// What must hold when two things happen at once: each of these guards has a case here that needs it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type KeptBook, keepSpaces } from "../keep.ts";
import { uuid } from "../space-fixture.ts";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";
import { type HelperPage, helperPage } from "./panel-fixture.tsx";

let f: HelperPage;
let b: BuilderServer;
let other: KeptBook | undefined;
beforeAll(async () => {
	f = await helperPage();
});
afterEach(async () => {
	other?.stop();
	other = undefined;
	await f.reset();
});
afterAll(() => f.close());

const open = async () => {
	b = builderServer();
	await f.start({ over: b });
	await f.enter();
};
const drawn = async () => {
	await open();
	await f.tell("A page for my walks");
	b.draw();
	await f.told();
};
const talk = () => f.book.talks.of(uuid(1));
const has = (name: string) => f.said().includes(name);
/** Nothing can be read from here on, until what this returns is called. */
const deaf = () => {
	const { more } = b.server;
	b.server.more = (method, ...rest) => {
		if (method === "GET") throw new TypeError("offline");
		return more?.(method, ...rest);
	};
	return () => {
		b.server.more = more;
	};
};
/** A promise that the server waits for before it answers. */
const held = () => {
	let go = () => {};
	b.server.hold = new Promise((resolve) => {
		go = resolve;
	});
	return () => {
		b.server.hold = undefined;
		go();
	};
};

test("a press whose answer was lost goes out under the same id as long as nothing is known of it", async () => {
	await drawn();
	const hear = deaf();
	b.server.lose = 1;
	await f.press("Build it like this");
	await f.settle(5);
	expect(has("No answer came. Press again")).toBe(true);
	// It had arrived. The page shows the drawing still, and the second press is the first one.
	expect(b.plan().state).toBe("building");
	await f.press("Build it like this");
	await f.settle(5);
	const [one, two, ...more] = b.presses().map(({ body }) => body);
	expect(more).toEqual([]);
	expect(two).toEqual(one as never);
	expect(has("This has just changed")).toBe(false);
	hear();
});

test("two presses at once are one", async () => {
	await drawn();
	const { id } = b.plan();
	await f.page.act(async () => {
		await Promise.all([
			talk().press(id, "build"),
			talk().press(id, "build"),
			talk().press(id, "stop"),
		]);
	});
	expect(b.presses()).toHaveLength(1);
	expect(b.plan().state).toBe("building");
});

test("while a press is on its way its button cannot be pressed", async () => {
	await drawn();
	const go = held();
	await f.press("Build it like this");
	expect(f.button("Build it like this", ".space-turns").disabled).toBe(true);
	go();
	await f.settle(10);
	expect(b.presses()).toHaveLength(1);
});

test("words sent twice at once are asked once", async () => {
	await open();
	await f.type(".space-helper textarea", "A page for my walks");
	await f.page.act(async () => {
		await Promise.all([talk().send(), talk().send()]);
	});
	expect(b.asks()).toHaveLength(1);
});

test("his own words stay when another page of this login throws its copy of them away", async () => {
	await open();
	await f.type(".space-helper textarea", "A long wish");
	other = keepSpaces("owner");
	const copy = other.book.talks.of(uuid(1));
	expect(copy.text).toBe("A long wish");
	copy.clear();
	await f.page.act(() => f.book.follow());
	expect(f.box()?.value).toBe("A long wish");
	expect(copy.text).toBe("");
	await f.start({ over: b });
	await f.enter();
	expect(f.box()?.value).toBe("A long wish");
});

const compose = (type: "compositionstart" | "compositionend") =>
	f.page.act(() => {
		f.box()?.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
	});

test("words that are taken while a word is being composed leave the box after that", async () => {
	await open();
	const go = held();
	await f.type(".space-helper textarea", "A page for my walks");
	await f.press("Send");
	await compose("compositionstart");
	await f.type(".space-helper textarea", "A page for my walks and w");
	go();
	await f.wait("Thinking of a way");
	expect(f.box()?.value).toBe("A page for my walks and w");
	await compose("compositionend");
	expect(f.box()?.value).toBe("and w");
});

test("words from elsewhere join the box only after a word is composed", async () => {
	b = builderServer();
	await f.start({ over: b, at: null });
	await f.enter(".space-new");
	await f.tell("Something for my walks");
	b.draw({}, "new");
	const made = b.live("new");
	other = keepSpaces("owner");
	other.book.talks.of(made).write("from the other page");
	await compose("compositionstart");
	await f.type(".space-helper textarea", "half a w");
	await f.told(null);
	expect(f.box()?.value).toBe("half a w");
	await compose("compositionend");
	expect(f.box()?.value).toBe("half a w\nfrom the other page");
});

test("a reading from before a press does not take back what the press brought", async () => {
	await drawn();
	const { more } = b.server;
	const old = await more?.(
		"GET",
		["talk"],
		new URLSearchParams({ space: uuid(1) }),
		{},
	);
	let go = () => {};
	const late = new Promise<void>((resolve) => {
		go = resolve;
	});
	let first = true;
	b.server.more = (method, path, ...rest) => {
		if (method !== "GET" || path[0] !== "talk" || !first)
			return more?.(method, path, ...rest);
		first = false;
		return late.then(() => old) as never;
	};
	const reading = talk().load();
	await f.press("Build it like this");
	await f.settle(5);
	expect(has("Do not build it")).toBe(true);
	const states: string[] = [];
	const stop = talk().subscribe(() => {
		const last = talk().turns.at(-1);
		if (last?.kind === "plan") states.push(last.state);
	});
	go();
	await f.page.act(() => reading);
	stop();
	expect(states).not.toContain("open");
	expect(has("Do not build it")).toBe(true);
});

test("an older plan offers no build while another one is at work", async () => {
	await open();
	await f.tell("A page for my walks");
	b.fail("no_answer");
	await f.told();
	const offered = () =>
		f.find(".space-yes")?.textContent.includes("Try again") ?? false;
	expect(offered()).toBe(true);
	b.ask("Something else");
	await f.told();
	expect(
		b.rows(uuid(1)).filter((turn) => turn.kind === "plan" && turn.may),
	).toHaveLength(1);
	expect(offered()).toBe(false);
});
