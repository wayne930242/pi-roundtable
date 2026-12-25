// What someone a Space is shared with can press on its pages, and its owner in his look at them:
// the server's own work on the definition, drawn by the page.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { sharedView } from "../../src/space/shared-view.ts";
import { KEPT, opening } from "../../src/testing/opening-space.ts";
import { ActionMenuHost } from "../components/action-menu.tsx";
import { type SpaceServer, spaceServer } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const shared = sharedView(opening).def;
/** Opens what there is to open, and finds nothing that acts for the owner. */
async function opensAll() {
	expect(f.text()).not.toContain("All of it");
	await f.page.click(f.button("More", '[data-el="more"]'));
	await f.until(() => f.text().includes("All of it"), "the long part");
	await f.page.click(f.button("Go on"));
	await f.until(() => f.find('[data-el="deeper"]'), "the next button");
	await f.page.click(f.button("Open the box"));
	expect(f.find("dialog[open]")?.textContent).toContain("Inside");
	for (const el of ["ask", "task", "fetch", "mine", "box_ask"])
		expect(f.find(`[data-el="${el}"]`)).toBeNull();
	expect(f.find('[data-el="plan"] button')).toBeNull();
	await f.page.click(f.button("Go there"));
	await f.until(() => f.find('[data-el="fold"]'), "the other page");
	await f.page.click(f.button("Folded"));
	expect(f.find('[data-el="fold"] [aria-expanded="true"]')).not.toBeNull();
	expect(f.text()).not.toContain(KEPT);
}

test("he opens a part, a sheet, a fold and another page, and nothing is sent by that", async () => {
	const server = spaceServer([{ def: shared, more: { by: "Ada" } }]);
	await f.open(server);
	await f.show();
	await opensAll();
	expect(server.writes()).toEqual([]);
});

test("its owner does the same in his look at it as the other one", async () => {
	const own = spaceServer([{ def: opening }]);
	const seen = spaceServer([{ def: shared, more: { by: "Ada" } }]);
	const answer: SpaceServer["answer"] = async (path, query, init) => {
		if (path.endsWith("/shares"))
			return Response.json({ people: [{ id: "a", name: "Ann", sees: true }] });
		return path.includes("/seen")
			? seen.answer(path.replace("/seen", ""), query, init)
			: own.answer(path, query, init);
	};
	await f.open({ ...own, answer });
	await f.show(undefined, <ActionMenuHost />);
	expect(f.find('[data-el="ask"]')).not.toBeNull();
	await f.page.click(f.button("More", ".space-head"));
	const item = [...document.querySelectorAll('[role="menuitem"]')].find(
		(one) => one.textContent === "Who sees it",
	);
	await f.page.click(item ?? null);
	await f.until(() => f.find('[aria-label="As Ann sees it"]'), "the people");
	await f.page.click(f.button("As Ann sees it", "dialog[open]"));
	await f.until(
		() => f.find(".space-seen") && f.find('[data-el="more"]'),
		"her page",
	);
	await opensAll();
	expect([...own.writes(), ...seen.writes()]).toEqual([]);
});
