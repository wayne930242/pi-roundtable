// What happens on the page once a plan is live, wherever he is by then, and how he takes it back:
// from the notice, from the talk, and from the list of all versions.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { health } from "../../../src/space/example/health.ts";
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

const page = () => f.find('.space-tabs [aria-selected="true"]')?.textContent;
const fresh = () => f.find("[data-fresh]")?.dataset.el;
const version = () => b.server.space().view.version;
const uses = () =>
	b.server.writes().filter(({ path }) => path.endsWith("/use"));
const drawn = async (width = 1280) => {
	b = builderServer();
	await f.start({ over: b, width });
	await f.enter();
	await f.tell("A page for my walks");
	b.draw();
	await f.told();
	await f.press("Build it like this");
	await f.settle(5);
};
const live = async () => {
	b.live();
	await f.told();
};
const undo = () => f.page.click(f.button("Undo", ".toaster"));

test("beside the page, the new page shows by itself, its new part is marked for a moment, and the notice takes it back", async () => {
	await drawn();
	expect(page()).toBe(health.pages[0]?.name ?? "");
	await live();
	await f.until(() => page() === "Walks", "the new page");
	await f.until(() => fresh() === "walktext", "the mark");
	expect(f.said()).toContain("The new look is up.");
	expect(f.toast()).toContain("Done. The new look is up.");
	await undo();
	await f.until(() => page() !== "Walks", "the old look");
	expect(version()).toBe(1);
	expect(uses()).toMatchObject([
		{ path: `spaces/${uuid(1)}/versions/1/use`, body: { from: 2 } },
	]);
	// And that can be taken back as well.
	await f.until(() => f.toast().includes("Back to the version before"), "told");
	await f.page.click(
		[...(f.find(".toaster")?.querySelectorAll("button") ?? [])].findLast(
			(one) => one.textContent === "Undo",
		) ?? null,
	);
	await f.until(() => page() === "Walks", "the new look again");
	expect(version()).toBe(2);
	expect(b.server.space().records.length).toBeGreaterThan(0);
	await f.settle(2300);
	expect(fresh()).toBeUndefined();
});

test("while he writes on the page it is not turned under his hands; the talk leads to it", async () => {
	await drawn();
	await f.type('[data-el="entry"] [name="note"]', "half a thought");
	f.find('[data-el="entry"] [name="note"]')?.focus();
	await live();
	await f.settle(20);
	expect(page()).toBe(health.pages[0]?.name ?? "");
	expect(
		f.find<HTMLInputElement>('[data-el="entry"] [name="note"]')?.value,
	).toBe("half a thought");
	expect(document.activeElement?.getAttribute("name")).toBe("note");
	await f.press("Have a look");
	await f.until(() => page() === "Walks", "the new page");
});

test("on a phone it lies over the page: he goes there from it, and finds the notice there", async () => {
	await drawn(390);
	expect(f.find("dialog.space-helper")?.hasAttribute("open")).toBe(true);
	await live();
	await f.wait("The new look is up.");
	expect(f.toast()).toBe("");
	await f.press("Have a look");
	await f.until(() => !f.find("dialog.space-helper[open]"), "the page");
	await f.until(() => page() === "Walks", "the new page");
	await f.until(() => f.toast().includes("The new look is up."), "the notice");
	await undo();
	await f.until(() => page() !== "Walks", "the old look");
});

test("put away, it tells of the drawing, the failure and the new look in a notice that leads there", async () => {
	b = builderServer();
	await f.start({ over: b });
	await f.enter();
	await f.tell("A page for my walks");
	await f.press("Put the Helper away");
	await f.until(() => !f.find(".space-helper"), "away");
	b.draw();
	await f.told();
	expect(f.toast()).toContain("The drawing is ready");
	await f.page.click(f.button("Show", ".toaster"));
	await f.wait("There will be a page for your walks.");
	await f.press("Build it like this");
	await f.settle(5);
	await f.press("Put the Helper away");
	await f.until(() => !f.find(".space-helper"), "away");
	expect(f.find("[data-helper-door]")?.textContent).toBe("At work");
	b.fail("not_working", { step: "swap" });
	await f.told();
	expect(f.toast()).toContain("It did not work out. Nothing was put up.");
	expect(f.find("[data-helper-door]")?.textContent).toBe("Adjust");
	await f.page.act(() => f.book.talks.of(uuid(1)).press(b.plan().id, "build"));
	await live();
	expect(page()).not.toBe("Walks");
	await f.page.click(f.button("Have a look", ".toaster"));
	await f.until(() => page() === "Walks", "the new page");
});

test("the talk goes back a version for as long as that one is live", async () => {
	await drawn();
	await live();
	await f.until(() => page() === "Walks", "the new page");
	await f.press("Back to the version before");
	await f.until(() => page() !== "Walks", "the old look");
	expect(f.said()).not.toContain("Back to the version before");
	expect(f.said()).not.toContain("Have a look");
});

test("a change of readers on the page refreshes the open drawing and the way back", async () => {
	b = builderServer();
	await f.start({ over: b });
	await f.enter();
	await f.tell("A page for my walks");
	b.draw();
	await f.told();
	const kept = b.server.space();
	const change = async (name: string) => {
		kept.view = { ...kept.view, people: [name], rev: kept.view.rev + 1 };
		await f.page.act(() => f.book.space(uuid(1)).load());
		await f.wait(`${name} will also see: Weight`);
	};
	const plan = b.plan();
	b.put(plan.id, {
		may: "build",
		mark: "ann",
		also: { ...plan.also, here: ["Ann will also see: Weight"], disclosures: 1 },
	});
	await change("Ann");
	await f.press("Build it like this");
	await f.until(() => b.presses().length, "the press");
	expect(b.presses()[0]?.body.mark).toBe("ann");
	await live();
	await f.until(() => page() === "Walks", "the new page");
	Object.assign(b.plan().live!, {
		undoDisclosure: ["Bea will also see: Weight"],
	});
	await change("Bea");
});

test("a notice about one Space leaves the talk about another where it is", async () => {
	b = builderServer([{ name: "Health" }, { name: "Reading" }]);
	b.ask("A page for my walks", uuid(2));
	b.draw({}, uuid(2));
	b.put(b.plan(uuid(2)).id, { state: "building", step: "swap" });
	await f.start({ over: b });
	await f.enter();
	await f.told(uuid(2));
	b.live(uuid(2));
	await f.told(uuid(2));
	await f.page.click(f.button("Have a look", ".toaster"));
	await f.settle(10);
	expect(window.location.hash).toBe(`#/space/${uuid(2)}`);
	expect(f.book.talks.open).toMatchObject({ at: uuid(1) });
	expect(f.book.talks.open?.talk.space).toBe(uuid(1));
});

const versions = async () => {
	await f.page.click(f.button("More", ".space-head"));
	await f.settle(5);
	await f.page.click(f.button("How it looked before"));
	await f.until(() => f.find(".space-versions"), "the list");
};
const rows = () =>
	[...(f.find(".space-versions")?.querySelectorAll("li") ?? [])].map(
		(one) => one.textContent,
	);

test("the notice for undo and the earlier version both name the additional readings", async () => {
	await drawn();
	const warning = "Ann will also see: Weight";
	b.live();
	Object.assign(b.plan().live!, {
		undoDisclosure: [warning],
		undoMark: "undo-seen",
	});
	const earlier = b.history(uuid(1)).find((v) => v.n === 1)!;
	earlier.disclosure = [warning];
	const kept = b.server.space();
	kept.view.people = ["Ann"];
	await f.told();
	await f.until(() => page() === "Walks", "the new page");
	await f.until(() => f.toast().includes("Undo"), "undo");
	expect(f.toast()).toContain(warning);
	await versions();
	expect(rows()[1]).toContain(warning);
	// The sheet is open while a different device changes who sees it.
	delete earlier.disclosure;
	kept.view = { ...kept.view, people: [], rev: kept.view.rev + 1 };
	await f.page.act(() => f.book.space(uuid(1)).load());
	await f.until(
		() => rows()[1] && !rows()[1]?.includes("Ann"),
		"the current readers",
	);
	expect(rows()[1]).toContain("Back to this one");
	await f.page.click(f.button("Back to this one", "dialog[open]"));
	await f.until(() => version() === 1, "back");
});

for (const via of ["notice", "talk", "sheet"])
	test(`a return through the ${via} sends what was shown and reopens the sheet on changed`, async () => {
		await drawn();
		b.live();
		Object.assign(b.plan().live!, { undoMark: "undo-seen" });
		const earlier = b.history(uuid(1)).find((one) => one.n === 1)!;
		Object.assign(earlier, { mark: "sheet-seen" });
		await f.told();
		await f.until(() => f.toast().includes("Undo"), "undo");
		if (via === "sheet") await versions();
		earlier.disclosure = ["Ann will also see: Weight"];
		b.refuse("changed");
		if (via === "sheet")
			await f.page.click(f.button("Back to this one", "dialog[open]"));
		else if (via === "notice") await undo();
		else await f.press("Back to the version before");
		await f.until(() => uses().length, "the press");
		expect(uses()[0]?.body.mark).toBe(
			via === "sheet" ? "sheet-seen" : "undo-seen",
		);
		await f.until(() => rows()[1]?.includes("Ann"), "the current disclosure");
		expect(version()).toBe(2);
	});

test("the list has every version with the live one marked; one that does not open offers nothing", async () => {
	b = builderServer();
	b.ask("A page for my walks");
	b.draw();
	b.live();
	b.history(uuid(1)).push({
		n: 0,
		say: "Older",
		at: "2025-12-01T08:00:00Z",
		when: "12/1 08:00",
		shut: true,
		def: health,
	});
	await f.start({ over: b });
	await versions();
	expect(rows()).toEqual([
		"Has a page for walks now2/1 08:05Now",
		"Just made1/1 08:00Back to this one",
		"Older12/1 08:00Does not open any more",
	]);
	expect(f.find("dialog[open]")?.textContent).toContain(
		"Nothing you recorded is lost.",
	);
	await f.page.click(f.button("Back to this one: Just made", "dialog[open]"));
	await f.until(() => version() === 1, "back");
	await f.until(
		() => f.toast().includes("Back to how it was on 1/1 08:00"),
		"told",
	);
	await undo();
	await f.until(() => version() === 2, "taken back");
});

test("a version lost on the way is asked for again as the same act; one overtaken says so", async () => {
	b = builderServer();
	b.ask("A page for my walks");
	b.draw();
	b.live();
	await f.start({ over: b });
	b.server.lose = 1;
	await versions();
	await f.page.click(f.button("Back to this one", "dialog[open]"));
	await f.until(() => f.toast().includes("Not sure"), "in doubt");
	await f.page.click(f.button("Ask again", ".toaster"));
	await f.until(() => f.toast().includes("Back to how it was"), "done");
	expect(new Set(uses().map(({ body }) => body.requestId)).size).toBe(1);
	expect(version()).toBe(1);
	b.refuse("changed");
	await undo();
	await f.until(
		() => f.toast().includes("This Space has just changed. Choose again."),
		"refused",
	);
	expect(version()).toBe(1);
});
