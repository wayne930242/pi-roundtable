// What the Helper's panel shows of every state, step and reason of the contract, and what he can do
// with each. The server is the contract in memory (`builder-fixture.ts`).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { PlanFault } from "../../../src/api-types.ts";
import { uuid } from "../space-fixture.ts";
import { type BuilderServer, builderServer, SVG } from "./builder-fixture.ts";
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
const buttons = () =>
	[...(f.find(".space-turns")?.querySelectorAll("button") ?? [])]
		.filter((one) => !one.matches(".space-drawing, dialog *"))
		.map((one) => one.textContent);
const steps = () =>
	[
		...(f
			.find(".space-helper")
			?.querySelectorAll<HTMLElement>(".space-steps li") ?? []),
	].map((one) => one.dataset.is);
const drawn = async (change: Parameters<BuilderServer["draw"]>[0] = {}) => {
	await open();
	await f.tell("A page for my walks");
	b.draw(change);
	await f.told();
};

test("one sentence brings a drawing with what will be true, one press builds it, and nothing asks a second time", async () => {
	await open();
	expect(f.said()).toContain("Say what should be different.");
	await f.tell("A page for my walks");
	expect(b.asks()).toMatchObject([
		{ space: uuid(1), text: "A page for my walks" },
	]);
	expect(f.said()).toContain("Thinking of a way");
	expect(f.box()?.value).toBe("");
	b.draw();
	await f.told();
	expect(f.said()).toContain("There will be a page for your walks.");
	expect(buttons()).toEqual(["Build it like this", "Change something"]);
	await f.press("Build it like this");
	await f.settle(5);
	expect(b.presses().map(({ path }) => path)).toEqual([
		`spaces/plans/${b.plan().id}/build`,
	]);
	expect(steps()).toEqual(["now", "next"]);
	expect(f.find("dialog[open]")).toBeNull();
});

test("the drawing is an image from a data address, described by its Space, page and parts, and never markup of the page", async () => {
	await drawn();
	const image = f.find<HTMLImageElement>(".space-drawing img");
	const [kind, code = ""] = (image?.getAttribute("src") ?? "").split(/,(.*)/s);
	expect(kind).toBe("data:image/svg+xml;charset=utf-8");
	expect(decodeURIComponent(code)).toBe(SVG);
	expect(code).not.toContain("#");
	expect(image?.alt).toBe(
		"Drawing of Health, page Walks. From top to bottom: Every walk and Record a walk.",
	);
	expect([image?.width, image?.height]).toEqual([340, 300]);
	expect(f.page.container.querySelector("svg script, script")).toBeNull();
	await f.page.click(f.find("button.space-drawing"));
	expect(f.find("dialog[open] .space-drawing img")?.getAttribute("src")).toBe(
		image?.getAttribute("src") ?? "none",
	);
	expect(f.page.container.querySelector("svg script, script")).toBeNull();
});

test("the pages that go and who else sees it stand on the drawing before he presses", async () => {
	await drawn({
		drops: ["Trend", "Steps"],
		seenBy: { people: ["Ann"], entry: true },
	});
	expect(f.said()).toContain(
		"This takes away: Trend and Steps. What was recorded there stays.",
	);
	expect(f.said()).toContain("Ann will see this page too, and can record here");
	expect(buttons()).toContain("Build it like this");
	b.draw({ seenBy: { people: ["Ann", "Ben"], entry: false } });
	await f.told();
	expect(f.said()).toContain("Ann and Ben will see this page too");
	expect(f.said()).not.toContain("can record here");
});

test("the other pages that come or change, and the kinds of record that do, stand on the drawing before he presses; none says nothing", async () => {
	const also = (change: object = {}) => ({
		also: { pages: [], kinds: [], added: [], here: [], ...change },
	});
	const told = () =>
		[...(f.find(".space-helper")?.querySelectorAll(".space-also") ?? [])].map(
			(one) => one.textContent,
		);
	await drawn(
		also({
			pages: ["Today", "Trend"],
			kinds: ["Blood pressure"],
			added: ["Sleep"],
		}),
	);
	expect(told()).toEqual([
		"These pages come with it: Sleep",
		"These pages change too: Today and Trend",
		"What a record looks like changes too: Blood pressure",
	]);
	expect(buttons()).toContain("Build it like this");
	b.draw(also({ kinds: ["Weight"] }));
	await f.told();
	expect(told()).toEqual(["What a record looks like changes too: Weight"]);
	b.draw(also());
	await f.told();
	expect(told()).toEqual([]);
});

test("what the drawing cannot show stands under it, before the button; more than five is behind one press that opens it in place", async () => {
	const also = (...here: string[]) => ({
		also: { pages: [], kinds: [], added: [], here },
	});
	const list = () => f.find(".space-helper .space-here");
	const seen = () =>
		[...(list()?.querySelectorAll("li") ?? [])]
			.filter((one) => !one.closest("details:not([open])"))
			.map((one) => one.textContent);
	const all = ["One", "Two", "Three", "Four", "Five", "Six", "Seven"];
	await drawn(also(...all.slice(0, 5)));
	expect(seen()).toEqual(all.slice(0, 5));
	expect(list()?.querySelector("details")).toBeNull();
	const at = (one: Element | null | undefined) =>
		f.find("button.space-drawing")?.compareDocumentPosition(one as Node);
	expect(at(list())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	expect(list()?.compareDocumentPosition(f.find(".space-yes") as Node)).toBe(
		Node.DOCUMENT_POSITION_FOLLOWING,
	);
	// Who hears the drawing hears the list with it.
	const told = f.find("button.space-drawing")?.getAttribute("aria-describedby");
	expect(told).toBeTruthy();
	expect(list()?.id).toBe(told as string);
	b.draw(also(...all));
	await f.told();
	expect(seen()).toEqual(all.slice(0, 5));
	const more = list()?.querySelector("summary");
	expect(more?.textContent).toBe("2 more changes");
	await f.page.click(more as HTMLElement);
	expect(seen()).toEqual(all);
	b.draw(also(...all.slice(0, 6)));
	await f.told();
	expect(list()?.querySelector("summary")?.textContent).toBe("1 more change");
	b.draw(also());
	await f.told();
	expect(list()).toBeNull();
	expect(f.find("button.space-drawing")?.hasAttribute("aria-describedby")).toBe(
		false,
	);
});

test("a question of the Helper takes the place of its thinking, and he answers it like any other words", async () => {
	await open();
	await f.tell("More walks");
	b.say("Which walks do you mean?");
	await f.told();
	expect(f.said()).toContain("Which walks do you mean?");
	expect(f.said()).not.toContain("Thinking of a way");
	expect(buttons()).toEqual([]);
	await f.tell("Those at night");
	expect(b.asks().map(({ text }) => text)).toEqual([
		"More walks",
		"Those at night",
	]);
});

test("the steps shown are those the build takes and the one it is at, with no number made up", async () => {
	await drawn();
	b.put(b.plan().id, { steps: ["write", "join", "try", "swap"] });
	b.step("write");
	await f.told();
	const named = () =>
		[
			...(f
				.find(".space-steps")
				?.querySelectorAll("li > span:nth-of-type(1)") ?? []),
		].map((one) => one.textContent);
	expect(named()).toEqual([
		"Write the new part",
		"Connect it to what is recorded",
		"Try every button",
		"Put up the new look",
	]);
	expect(steps()).toEqual(["now", "next", "next", "next"]);
	expect(f.find('[aria-current="step"]')?.textContent).toContain("Write");
	expect(buttons()).toEqual(["Do not build it"]);
	b.step("try");
	await f.told();
	expect(steps()).toEqual(["done", "done", "now", "next"]);
	// Once it is being put up, it cannot be stopped any more.
	b.step("swap");
	await f.told();
	expect(steps()).toEqual(["done", "done", "done", "now"]);
	expect(buttons()).toEqual([]);
	expect(f.said()).not.toContain("%");
	expect(f.find(".space-helper progress")).toBeNull();
});

test("a build he stops says that nothing changed, and goes on after all", async () => {
	await drawn();
	await f.press("Build it like this");
	await f.settle(5);
	f.button("Do not build it", ".space-helper").focus();
	await f.press("Do not build it");
	await f.settle(5);
	expect(b.plan().state).toBe("stopped");
	expect(f.said()).toContain("Stopped. Nothing was put up.");
	expect(f.said()).toContain("Health is as it was, and every record is there.");
	expect(buttons()).toEqual(["Build it after all", "Change something"]);
	// The button he pressed is gone, so the keyboard goes on where its place was.
	expect(document.activeElement?.textContent).toBe("Build it after all");
	await f.press("Build it after all");
	await f.settle(5);
	expect(b.plan().state).toBe("building");
});

test("a stopped plan that another version left behind offers no build", async () => {
	await drawn();
	b.put(b.plan().id, {
		state: "stopped",
		steps: ["join", "swap"],
		step: "join",
	});
	await f.told();
	expect(buttons()).toEqual(["Change something"]);
});

test("a drawing that was drawn anew is one line, and one that is out of date says why", async () => {
	await drawn();
	b.ask("Put it first");
	b.draw({ will: "The page for your walks comes first." });
	await f.told();
	expect(f.said()).toContain(
		"This drawing has been changed. See the one below.",
	);
	expect(f.find(".space-helper")?.querySelectorAll("img")).toHaveLength(1);
	b.put(b.plan().id, { state: "replaced", why: "moved" });
	await f.told();
	expect(f.said()).toContain("the drawing is out of date. Say it again");
	expect(buttons()).toEqual([]);
});

/** Each reason, and what of its sentence tells him what to do. */
const FAULTS: Record<PlanFault, string> = {
	no_idea: "Try other words",
	no_answer: "Try again",
	no_model: "Once another one is set, try again",
	cut: "Try again",
	too_slow: "ask for a little less",
	moved: "Say it again and I draw it anew",
	archived: "cannot be changed",
	signed_out: "Try again now",
	knight_gone: "Tell me who takes over",
	schedule_gone: "Tell me which one to show instead",
	source_gone: "Tell me what to show instead",
	unfit: "Say it again and I draw it anew",
	not_working: "ask for another way",
	no_tester: "Try again a little later",
	too_many: "Open one of them and adjust it instead",
	unavailable: "Try again a little later",
};
test("every reason a plan can fail for has its own words and what he can do now, and no code of it is shown", async () => {
	await drawn();
	const said = new Set<string>();
	for (const [why, now] of Object.entries(FAULTS) as [PlanFault, string][]) {
		b.fail(why, { steps: ["join", "swap"], step: "join" });
		await f.told();
		const text = f.find(".space-end")?.textContent ?? "";
		expect([why, text.includes(now)]).toEqual([why, true]);
		expect(text).toContain("It did not work out. Nothing was put up.");
		expect(text).toContain("Health is as it was");
		expect(text).not.toContain("_");
		expect(steps()).toEqual(["failed", "next"]);
		expect(buttons()).toEqual(["Try again", "Another way"]);
		said.add(text);
	}
	expect(said.size).toBe(Object.keys(FAULTS).length);
});

test("a plan that failed before there was a drawing thinks again, or takes other words", async () => {
	await open();
	await f.tell("Everything at once");
	b.fail("no_idea");
	await f.told();
	expect(f.said()).toContain("I cannot think of a way to do that.");
	expect(f.said()).not.toContain("Nothing was put up");
	await f.press("Another way");
	expect(document.activeElement).toBe(f.box());
	await f.press("Try again");
	await f.settle(5);
	expect(f.said()).toContain("Thinking of a way");
});

test("a press that is refused says why at the drawing, and the button is still there", async () => {
	await drawn();
	b.refuse("too_often");
	await f.press("Build it like this");
	await f.settle(5);
	expect(f.find(".space-plan .space-told")?.textContent).toBe(
		"That was a lot within an hour. Press again a little later.",
	);
	expect(buttons()).toContain("Build it like this");
	expect(f.said()).not.toContain("too_often");
});

test("a press whose answer is lost is the same press again", async () => {
	await drawn();
	b.server.down = true;
	await f.press("Build it like this");
	await f.settle(5);
	expect(f.said()).toContain("No answer came. Press again");
	b.server.down = false;
	b.server.lose = 1;
	await f.press("Build it like this");
	await f.settle(5);
	// It had arrived, and the page finds out by itself.
	await f.until(() => steps().length, "the steps");
	expect(f.said()).not.toContain("No answer came");
	const sent = b.presses().map(({ body }) => body.requestId);
	expect(new Set(sent).size).toBe(1);
});

test("a change of state is told once, politely, and nothing that arrives takes the focus or scrolls", async () => {
	await drawn();
	const news = () =>
		[
			...(f.find(".space-helper")?.querySelectorAll('[role="status"]') ?? []),
		].filter((one) => one.textContent !== "");
	expect(news().map((one) => one.textContent)).toEqual([
		"The drawing is ready",
	]);
	expect(
		f.find(".space-helper [aria-live=assertive], .space-helper [role=alert]"),
	).toBeNull();
	const log = f.find(".space-log");
	if (!log) throw new Error("no log");
	log.scrollTop = 40;
	f.box()?.focus();
	b.put(b.plan().id, { steps: ["join", "swap"] });
	b.step("join");
	await f.told();
	b.fail("no_answer");
	await f.told();
	expect(news().map((one) => one.textContent)).toEqual([
		"It did not work out. Nothing was put up.",
	]);
	expect(document.activeElement).toBe(f.box());
	expect(log.scrollTop).toBe(40);
	// The same again is news again, and what he does himself is none.
	await f.press("Try again");
	await f.settle(5);
	expect(news().map((one) => one.textContent)).not.toContain(
		"It did not work out. Nothing was put up.",
	);
});

test("earlier words are read a page at a time", async () => {
	const over = builderServer();
	over.page = 4;
	for (const n of [1, 2, 3, 4]) {
		over.ask(`Request ${n}`);
		over.fail("no_idea");
	}
	await open(over);
	expect(f.said()).not.toContain("Request 2");
	await f.press("What was said before");
	await f.settle(5);
	expect(f.said()).toContain("Request 1");
	expect(f.said().indexOf("Request 1")).toBeLessThan(
		f.said().indexOf("Request 4"),
	);
	expect(f.said()).not.toContain("What was said before");
});
