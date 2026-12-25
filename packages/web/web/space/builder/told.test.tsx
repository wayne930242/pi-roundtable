// How the page shows what a plan tells beside its drawing.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";
import { type HelperPage, helperPage } from "./panel-fixture.tsx";

let f: HelperPage;
let b: BuilderServer;
beforeAll(async () => {
	f = await helperPage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const told = (more: object = {}) => ({
	also: { pages: [], kinds: [], added: [], here: [], ...more },
});
const drawn = async (more: object) => {
	b = builderServer();
	await f.start({ over: b });
	await f.enter();
	await f.tell("A page for my walks");
	b.draw(told(more));
	await f.told();
};
const line = () => f.find(".space-yes");
const lines = () =>
	[...(f.find(".space-here")?.querySelectorAll("li") ?? [])].map(
		(one) => one.textContent ?? "",
	);
const seven = ["One", "Two", "Three", "Four", "Five", "Six", "Seven"];

test("that more is told than he sees stands beside the button he would press, by its number", async () => {
	await drawn({ here: seven });
	expect(line()?.textContent).toContain("2 more changes are told above");
	const build = f.button("Build it like this", ".space-yes");
	const described = build.getAttribute("aria-describedby") ?? "none";
	expect(document.getElementById(described)?.textContent).toBe(
		"2 more changes are told above",
	);
	b.draw(told({ here: seven.slice(0, 6) }));
	await f.told();
	expect(line()?.textContent).toContain("1 more change is told above");
	b.draw(told({ here: seven.slice(0, 5) }));
	await f.told();
	expect(line()?.textContent).toBe("Build it like thisChange something");
	expect(
		f
			.button("Build it like this", ".space-yes")
			.hasAttribute("aria-describedby"),
	).toBe(false);
});

test("it stands there too where a stopped or failed plan is built after all", async () => {
	await drawn({ here: seven });
	b.fail("cut");
	await f.told();
	expect(line()?.textContent).toContain("2 more changes are told above");
	b.put(b.plan().id, { state: "stopped", why: null, may: "build" });
	await f.told();
	expect(line()?.textContent).toContain("2 more changes are told above");
});

test("it does not stand on a plan that has no button to press now", async () => {
	await drawn({ here: seven });
	b.fail("cut");
	await f.told();
	expect(line()?.textContent).toContain("2 more changes are told above");
	b.ask("From another page");
	await f.told();
	expect(f.said()).not.toContain("told above");
});

test("of a part that is only sketched he hears before he presses, and where it does not show", async () => {
	await drawn({});
	expect(f.said()).not.toContain("dashed");
	b.draw({ ...told(), custom: { drawn: true, parts: ["Pots", "Map"] } });
	await f.told();
	const above = () => line()?.textContent ?? "";
	expect(f.said()).toContain("The dashed part is only a rough sketch.");
	expect(above()).toContain("Pots and Map: not shown on an iPhone.");
	const build = f.button("Build it like this", ".space-yes");
	const described = build.getAttribute("aria-describedby") ?? "";
	expect(
		described.split(" ").map((id) => document.getElementById(id)?.textContent),
	).toEqual([
		"Pots and Map: not shown on an iPhone. There it says to open it in Chrome on a computer.",
	]);
	// One that is there already and stays as it is brings nothing new to an iPhone.
	b.draw({ ...told(), custom: { drawn: true, parts: [] } });
	await f.told();
	expect(f.said()).toContain("The dashed part is only a rough sketch.");
	expect(above()).not.toContain("iPhone");
	b.draw({
		...told({ here: seven }),
		custom: { drawn: false, parts: ["Pots"] },
	});
	await f.told();
	expect(f.said()).not.toContain("dashed");
	expect(above()).toContain("2 more changes are told above");
	expect(above()).toContain("Pots: not shown on an iPhone.");
	expect(
		f
			.button("Build it like this", ".space-yes")
			.getAttribute("aria-describedby")
			?.split(" "),
	).toHaveLength(2);
});

test("every shared reading stands in full before the ordinary fold", async () => {
	const all = seven.map(
		(name) => `Ann will also see: ${name} ${"field ".repeat(30)}end`,
	);
	await drawn({ here: [...all, ...seven], disclosures: all.length });
	expect(lines().slice(0, all.length)).toEqual(all);
	expect(f.find(".space-here details")?.textContent).not.toContain("Ann");
	expect(f.find(".space-here summary")?.textContent).toBe("2 more changes");
});

test("a long sentence is cut, and all of it is there in place at one press", async () => {
	const long = `Pressing “Go” asks Guide: ${"all of it ".repeat(60)}and stop.`;
	await drawn({ here: ["Short.", long] });
	const [short, cut = ""] = lines();
	expect(short).toBe("Short.");
	expect(cut).toEndWith("…Show all");
	expect(cut.length).toBeLessThan(180);
	const all = f.button("Show all", ".space-here");
	all.focus();
	await f.page.click(all);
	expect(lines()).toEqual(["Short.", long]);
	expect(document.activeElement?.tagName).toBe("LI");
	expect(document.activeElement?.textContent).toBe(long);
});

test("of many pages five are named, and how many more there are", async () => {
	await drawn({ pages: seven, added: seven.slice(0, 5) });
	expect(f.said()).toContain(
		"These pages change too: One, Two, Three, Four, Five and 2 more",
	);
	expect(f.said()).toContain(
		"These pages come with it: One, Two, Three, Four and Five",
	);
});
