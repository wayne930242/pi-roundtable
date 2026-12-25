// A press on a plan: it is about what he saw, it is done once, and where the keyboard stands after it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { uuid } from "../space-fixture.ts";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";
import { type HelperPage, helperPage } from "./panel-fixture.tsx";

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
/** He asked, and this came of it. */
const asked = async (then: () => unknown) => {
	await open();
	await f.tell("A page for my walks");
	then();
	await f.told();
};
const note = () => f.find(".space-plan > .space-told")?.textContent;
const has = (name: string) =>
	[...(f.find(".space-turns")?.querySelectorAll("button") ?? [])].some(
		(one) => one.textContent === name,
	);
const press = async (name: string) => {
	await f.press(name);
	await f.settle(5);
};
const LOOK = "This has just changed. Look again before you press.";

test("“try again” on a failure does not build a drawing that came on another device: he is shown it first", async () => {
	await asked(() => b.fail("no_answer"));
	// Another device tried again, and has a drawing.
	b.put(b.plan().id, { state: "thinking", why: null });
	b.draw({ will: "Drawn elsewhere." });
	await press("Try again");
	expect(b.plan().state).toBe("open");
	expect(b.presses()[0]?.body).toMatchObject({ state: "failed" });
	expect(f.said()).toContain("Drawn elsewhere.");
	expect(note()).toBe(LOOK);
	await press("Build it like this");
	expect(b.plan().state).toBe("building");
	expect(b.presses()[1]?.body).toMatchObject({
		state: "open",
		mark: b.plan().mark,
	});
	expect(note()).toBe("");
});

test("also when the state is the same and only the drawing is another", async () => {
	await asked(() => b.fail("no_answer"));
	b.draw({ will: "Drawn elsewhere." });
	b.fail("no_tester");
	await press("Try again");
	expect(b.plan().state).toBe("failed");
	expect(f.said()).toContain("Drawn elsewhere.");
	expect(note()).toBe(LOOK);
});

test("“do not build it” says that it was too late, or that somebody else had stopped it", async () => {
	await asked(() => {
		b.draw();
		b.put(b.plan().id, { steps: ["join", "swap"] });
		b.step("join");
	});
	b.put(b.plan().id, { state: "stopped", may: "build" });
	await press("Do not build it");
	expect(note()).toBe(LOOK);
	expect(has("Build it after all")).toBe(true);
	b.step("join");
	await f.told();
	b.live();
	await press("Do not build it");
	expect(note()).toBe("It was too late to stop it.");
});

test("words are about the plan he sees: when it is another one they wait in the box, and he is shown it", async () => {
	await asked(() => b.draw());
	b.ask("From another device");
	b.draw({ will: "Drawn elsewhere." });
	const [, seen] = b.rows(uuid(1));
	await f.tell("Put it first");
	expect(b.asks()[1]?.saw).toEqual({
		plan: seen?.id ?? "",
		state: "open",
		mark: expect.any(String) as never,
	});
	expect(f.box()?.value).toBe("Put it first");
	expect(f.find(".space-tell .space-told")?.textContent).toBe(
		"This has just changed. Look at it, then send your words.",
	);
	expect(f.said()).toContain("Drawn elsewhere.");
	await press("Send");
	expect(f.box()?.value).toBe("");
	expect(b.rows(uuid(1)).at(-2)).toMatchObject({ text: "Put it first" });
});

const here = () => document.activeElement;
/** The keyboard stands on what the Helper says to this request, and on nothing that can be pressed. */
const onPlan = () => {
	const at = here();
	return at?.matches(".space-answer") && at.contains(f.find(".space-plan"));
};
const pressed = async (name: string) => {
	f.button(name, ".space-turns").focus();
	await press(name);
};

test("after a press the keyboard stands on the plan, whatever comes of it, and never on another press", async () => {
	await asked(() => b.draw());
	await pressed("Build it like this");
	expect(b.plan().state).toBe("building");
	expect(onPlan()).toBe(true);
	await pressed("Do not build it");
	expect(b.plan().state).toBe("stopped");
	expect(onPlan()).toBe(true);
	b.refuse("too_often");
	await pressed("Build it after all");
	expect(note()).toContain("Press again a little later");
	expect(onPlan()).toBe(true);
	b.fail("no_answer", { drawing: undefined, will: undefined, mark: undefined });
	await f.told();
	await pressed("Try again");
	expect(f.said()).toContain("Thinking of a way");
	expect(here()?.matches(".space-answer")).toBe(true);
	b.say("Which walks do you mean?");
	await f.told();
	expect(here()?.matches(".space-answer")).toBe(true);
	expect(here()?.textContent).toContain("Which walks do you mean?");
});

test("nor is it lost when he goes back to the version before", async () => {
	await asked(() => b.draw());
	b.live();
	await f.told();
	await f.settle(50);
	await pressed("Back to the version before");
	await f.settle(50);
	expect(has("Back to the version before")).toBe(false);
	expect(onPlan()).toBe(true);
});

test("what arrives by itself moves the keyboard nowhere", async () => {
	await asked(() => b.draw());
	f.box()?.focus();
	b.step("join");
	await f.told();
	expect(here()).toBe(f.box());
});

test("a key that is held presses nothing in the panel", async () => {
	await asked(() => b.draw());
	const held = (node: Element | null, key: string, repeat = true) => {
		const event = new KeyboardEvent("keydown", {
			key,
			repeat,
			bubbles: true,
			cancelable: true,
		});
		node?.dispatchEvent(event);
		// The browser presses a button at a key that nobody took.
		return !event.defaultPrevented;
	};
	const build = f.button("Build it like this", ".space-turns");
	expect(held(build, "Enter", false)).toBe(true);
	expect(held(build, "Enter")).toBe(false);
	expect(held(build, " ")).toBe(false);
	await f.type(".space-helper textarea", "Put it first");
	expect(held(f.box(), " ")).toBe(true);
	await f.key(f.box(), "Enter", { repeat: true });
	await f.settle(5);
	expect(b.asks()).toHaveLength(1);
	await f.key(f.box(), "Enter");
	await f.settle(5);
	expect(b.asks()).toHaveLength(2);
});

test("a drawing from another device is news, also when it comes together with its request", async () => {
	await asked(() => b.draw());
	await f.page.act(() => {
		f.book.talks.news = "";
	});
	b.ask("From another device");
	b.draw({ will: "Drawn elsewhere." });
	await f.told();
	const news = () =>
		[...(f.find(".space-helper")?.querySelectorAll('[role="status"]') ?? [])]
			.map((one) => one.textContent)
			.join();
	expect(news()).toContain("The drawing is ready");
	// Reading the same again is none.
	await f.page.act(() => {
		f.book.talks.news = "";
	});
	await f.told();
	expect(news()).not.toContain("The drawing is ready");
});
