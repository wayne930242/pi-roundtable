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
