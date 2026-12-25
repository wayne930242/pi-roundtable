// His Space as someone else sees it: a look from the side, which finds nothing of his on the device
// and leaves nothing there. What the server gives that person is tested in `src/space/shares.test.ts`.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { ActionMenuHost } from "../components/action-menu.tsx";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";
import { type SpacePageFixture, spacePage } from "./space-page-fixture.tsx";

let f: SpacePageFixture;
beforeAll(async () => {
	f = await spacePage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const PEOPLE = [
	{ id: "ann", name: "Ann", sees: true },
	{ id: "ben", name: "Ben", sees: false },
];
/** The server with its answers for the sheet, and for what Ann gets of the Space. */
function shared(): SpaceServer {
	const server = spaceServer();
	const answer: SpaceServer["answer"] = async (path, query, init) => {
		if (path.endsWith("/shares")) return Response.json({ people: PEOPLE });
		const seen = path.includes("/seen");
		const response = await server.answer(
			path.replace("/seen", ""),
			query,
			init,
		);
		if (!seen || path.endsWith("/data")) return response;
		return Response.json({ ...(await response?.json()), by: "Ada" });
	};
	return { ...server, answer };
}
const field = (name: string) =>
	f.find<HTMLInputElement>(`[data-el="entry"] [name="${name}"]`);
const device = () => JSON.stringify({ ...localStorage });
const sheet = async () => {
	await f.page.click(f.button("More", ".space-head"));
	const item = [...document.querySelectorAll('[role="menuitem"]')].find(
		(one) => one.textContent === "Who sees it",
	);
	await f.page.click(item ?? null);
	await f.until(() => f.find('[aria-label="As Ann sees it"]'), "the people");
};

test("what he typed himself is not in it, and what he types or turns to there stays nowhere", async () => {
	await f.open(shared());
	await f.show(uuid(1), <ActionMenuHost />);
	await f.type('[data-el="entry"] [name="note"]', "mine alone");
	const before = device();
	expect(before).toContain("mine alone");
	await sheet();
	await f.page.click(f.button("As Ann sees it", "dialog[open]"));
	await f.until(() => f.find(".space-seen") && field("note"), "her page");
	expect(field("note")?.value).toBe("");
	expect(f.text()).not.toContain("mine alone");
	await f.type('[data-el="entry"] [name="note"]', "only a look");
	expect(field("note")?.value).toBe("only a look");
	expect(device()).toBe(before);
	const [, second] = f.page.container.querySelectorAll<HTMLElement>(
		".space-tabs [role=tab]",
	);
	await f.page.click(second ?? null);
	expect(device()).toBe(before);
	await f.page.click(f.button("Back to mine"));
	await f.until(() => f.find("[data-helper-door], [aria-label=More]"), "his");
	expect(field("note")?.value).toBe("mine alone");
	expect(f.book.unsaved()).toBe(1);
	expect(device()).toBe(before);
});

test("in the sheet of who sees it, every line has the whole width", async () => {
	await f.open(shared());
	await f.show(uuid(1), <ActionMenuHost />);
	await sheet();
	const lines = f.find('[aria-label="As Ann sees it"]')?.closest("ul");
	const box = lines?.parentElement;
	if (!box) throw new Error("no sheet");
	expect(box.children.length).toBeGreaterThan(2);
	expect(getComputedStyle(box).display).toBe("block");
});
