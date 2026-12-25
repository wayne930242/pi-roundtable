// Where the Helper is found, and where not; how it opens, closes and finds its state again.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { store } from "../../lib/app-store.ts";
import { frameListeners } from "../../lib/frame-taps.ts";
import { keepSpaces } from "../keep.ts";
import { spaceServer, uuid } from "../space-fixture.ts";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";
import { type HelperPage, helperPage } from "./panel-fixture.tsx";

let f: HelperPage;
let b: BuilderServer;
beforeAll(async () => {
	f = await helperPage();
});
afterEach(() => f.reset());
afterAll(() => f.close());

const door = () => f.find("[data-helper-door]");
const without = () => {
	b = builderServer();
	b.server.more = undefined;
	return b;
};

const menu = async () => {
	await f.page.click(f.find('.space-head [aria-label="More"]'));
	return [...document.querySelectorAll('[role="menuitem"]')].map(
		(one) => one.textContent,
	);
};

test("on a host without a Builder every place is empty, and it is asked about once", async () => {
	await f.start({ over: without() });
	expect(door()).toBeNull();
	// Its owner's own menu is there all the same, with nothing of the Builder in it.
	expect(await menu()).toEqual(["Who sees it", "Rename", "Archive"]);
	await f.start({ over: b, at: null });
	expect(f.find(".space-new")).toBeNull();
	b = builderServer([]);
	b.server.more = undefined;
	await f.start({ over: b, at: null });
	expect(f.text()).toContain("No Spaces yet");
	expect(f.find("textarea")).toBeNull();
	await f.settle(30);
	expect(
		b.server.calls.filter(({ path }) => path === "spaces/talk"),
	).toHaveLength(1);
});

test("a person a Space is shared with finds none of it there", async () => {
	b = builderServer([{ name: "Health", more: { by: "Ann" } }]);
	await f.start({ over: b });
	expect(f.text()).toContain("Health");
	expect(door()).toBeNull();
	expect(f.find('.space-head [aria-label="More"]')).toBeNull();
});

test("an archived Space takes no change, but words written to the Helper there are still found", async () => {
	b = builderServer([
		{ name: "Health", more: { archivedAt: "2026-01-31T00:00:00Z" } },
	]);
	await f.start({ over: b });
	expect(door()).toBeNull();
	localStorage.clear();
	await f.start({ over: b });
	await f.page.act(() => f.book.talks.of(uuid(1)).write("half a thought"));
	await f.enter();
	expect(f.box()?.value).toBe("half a thought");
});

test("beside the page the box has the focus, Escape puts it away and gives the focus back", async () => {
	b = builderServer();
	await f.start({ over: b });
	expect(door()?.getAttribute("aria-expanded")).toBe("false");
	await f.enter();
	expect(f.find("aside.space-helper")?.getAttribute("aria-label")).toBe(
		"Helper",
	);
	expect(f.said()).toContain("Adjust Health");
	expect(door()?.getAttribute("aria-expanded")).toBe("true");
	expect(document.activeElement).toBe(f.box());
	await f.key(f.box(), "Escape");
	expect(document.activeElement).toBe(door());
	await f.until(() => !f.find(".space-helper"), "away");
});

test("on a phone it is a dialog over the page whose way back stands first, with no keyboard called up", async () => {
	b = builderServer();
	await f.start({ over: b, width: 390 });
	await f.enter();
	const panel = f.find("dialog.space-helper");
	expect(panel?.hasAttribute("open")).toBe(true);
	expect(panel?.querySelector("button")?.getAttribute("aria-label")).toBe(
		"Back",
	);
	expect(document.activeElement).not.toBe(f.box());
	await f.press("Back");
	await f.until(() => !f.find(".space-helper"), "away");
});

test("the first Space begins with one sentence on the shelf, which goes to the Helper", async () => {
	b = builderServer([]);
	await f.start({ over: b, at: null });
	expect(f.text()).toContain("Say what you want, in one sentence");
	await f.type(".space-first textarea", "Something for my walks");
	await f.page.click(f.button("Send", ".space-first"));
	await f.wait("Thinking of a way");
	expect(f.said()).toContain("Make a new Space");
	expect(b.asks()).toMatchObject([{ text: "Something for my walks" }]);
	// After a reload the way back to it stands in place of the box.
	await f.start({ over: b, at: null });
	expect(f.find(".space-first textarea")).toBeNull();
	expect(door()?.textContent).toBe("At work");
	await f.enter();
	expect(f.said()).toContain("Something for my walks");
});

test("a new Space opens as soon as it is made, with the talk about it beside it", async () => {
	b = builderServer();
	await f.start({ over: b, at: null });
	await f.enter(".space-new");
	await f.tell("Something for my walks");
	b.draw({}, "new");
	await f.told(null);
	await f.press("Build it like this");
	await f.settle(5);
	const made = b.live("new");
	await f.told(null);
	await f.until(() => window.location.hash === `#/space/${made}`, "the Space");
	await f.show(made);
	await f.until(
		() => f.find('.space-tabs [aria-selected="true"]')?.textContent === "Walks",
		"its page",
	);
	expect(f.said()).toContain("Adjust Walks");
	expect(f.said()).toContain("Something for my walks");
	expect(f.said()).toContain("Walks is ready and in use.");
	expect(f.said()).not.toContain("Back to the version before");
	// The next one is another talk.
	await f.show(null);
	await f.enter(".space-new");
	expect(f.said()).not.toContain("Something for my walks");
});

test("a build goes on without the page, which finds its state again after a reload", async () => {
	b = builderServer();
	await f.start({ over: b });
	await f.enter();
	await f.tell("A page for my walks");
	b.draw();
	await f.told();
	await f.press("Build it like this");
	await f.settle(5);
	expect(f.said()).toContain("It goes on when you leave this page.");
	const writes = b.server.writes().length;
	await f.start({ over: b });
	expect(door()?.textContent).toBe("At work");
	await f.enter();
	expect(f.find('[aria-current="step"]')?.textContent).toContain("Connect");
	b.live();
	await f.start({ over: b });
	expect(door()?.textContent).toBe("Adjust");
	await f.enter();
	expect(f.said()).toContain("The new look is up.");
	expect(b.server.writes()).toHaveLength(writes);
});

test("a talk that cannot be read says so, and is read again on his press", async () => {
	b = builderServer();
	b.ask("A page for my walks");
	const { more } = b.server;
	b.server.more = (method, parts, query, body) =>
		query.has("space")
			? Response.json({ error: "x", code: "unavailable" }, { status: 500 })
			: more?.(method, parts, query, body);
	await f.start({ over: b });
	await f.enter();
	expect(f.said()).toContain("What was said here could not be read.");
	b.server.more = more;
	await f.press("Try again");
	await f.wait("A page for my walks");
});

test("archived Spaces are listed and open, each with the way to put it back", async () => {
	b = builderServer([
		{ name: "Health" },
		{ name: "Old one", more: { archivedAt: "2026-01-31T00:00:00Z" } },
	]);
	await f.start({ over: b, at: null });
	await f.page.click(f.button("1 archived"));
	await f.until(() => f.find(".space-put-away a"), "the list");
	const links = [...(f.find(".space-put-away")?.querySelectorAll("a") ?? [])];
	expect(links.map((one) => one.textContent)).toEqual(["Old one"]);
	expect(links[0]?.getAttribute("href")).toBe(`#/space/${uuid(2)}`);
	expect(f.button("Put “Old one” back").textContent).toBe("Put it back");
});

test("a frame says which talk to read; only while the socket is away is one at work asked after", async () => {
	b = builderServer();
	await f.start({ over: b });
	const kept = keepSpaces("owner");
	const reads = (path: string) =>
		b.server.calls.filter((one) => one.method === "GET" && one.path === path)
			.length;
	const connection = (status: "open" | "reconnecting") =>
		f.page.act(() => store.dispatch({ type: "connection", status }));
	const tell = (talk: string[]) => {
		for (const hear of frameListeners) hear({ type: "spaces", ids: [], talk });
	};
	try {
		await connection("open");
		kept.book.talks.of(uuid(1));
		await f.settle(20);
		const path = `spaces/talk?space=${uuid(1)}`;
		const [talk, fresh, shelf] = [
			reads(path),
			reads("spaces/talk"),
			reads("spaces"),
		];
		b.ask("From another page");
		tell([uuid(1)]);
		await f.settle(150);
		expect(kept.book.talks.of(uuid(1)).working?.state).toBe("thinking");
		expect([reads(path), reads("spaces/talk"), reads("spaces")]).toEqual([
			talk + 1,
			fresh,
			shelf,
		]);
		await f.settle(4200);
		expect(reads(path)).toBe(talk + 1);
		await connection("reconnecting");
		await f.settle(4200);
		expect(reads(path)).toBe(talk + 2);
	} finally {
		kept.stop();
	}
}, 15_000);

test("the server of Spaces alone has no talk", async () => {
	const answer = await spaceServer().answer(
		"api/spaces/talk",
		new URLSearchParams(),
	);
	expect(answer?.status).toBe(404);
});
