import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { loadKit } from "../../lib/kit.ts";
import { currentRoute, hrefFor, setRouting } from "../../lib/router.ts";
import { uuid } from "../space-fixture.ts";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";
import { type HelperPage, helperPage } from "./panel-fixture.tsx";

const from = { agent: "scout", name: "Scout" };
const draft = uuid(80);
const key = `new:${draft}`;
let f: HelperPage;
beforeAll(async () => {
	await loadKit();
	f = await helperPage();
});
afterEach(async () => {
	setRouting(undefined);
	window.history.replaceState(null, "", "/");
	await f.reset();
});
afterAll(() => f.close());

function dispatch(b: BuilderServer, at = key) {
	const plan = b.ask("Track water", at);
	Object.assign(b.rows(at).at(-2) ?? {}, { from });
	return plan;
}

test("the knight's request is his, with his face, and a plan that allows a stop can be stopped even while thinking", async () => {
	const b = builderServer();
	b.put(dispatch(b, uuid(1)).id, { may: "stop" });
	await f.start({ over: b });
	await f.enter();
	expect(f.said()).toContain("Requested by Scout");
	expect(f.said()).not.toContain("You:");
	expect(
		f.find(".space-turns li:first-child svg, .space-turns li:first-child img"),
	).not.toBeNull();
	await f.press("Do not build it");
	await f.wait("Stopped.");
	expect(f.text()).not.toContain("Discard draft");
	expect(b.presses()[0]?.path).toEndWith("/stop");
});

test("a waiting book opens with its talk and tells why the drawing waits, right above the press", async () => {
	const b = builderServer();
	dispatch(b, uuid(1));
	b.draw({ waiting: "readers" });
	await f.start({ over: b, at: null });
	await f.page.act(() => {
		Object.assign(f.book.cards?.[0] ?? {}, { waiting: true, from });
		f.book.arrive(uuid(2));
	});
	expect(f.text()).toContain("Made by Scout");
	expect(f.text()).toContain("A drawing is waiting for you");
	await f.show(uuid(1));
	expect(f.find(".space-yes")?.textContent).toContain("Others can see this");
});

test("a shelf with only drafts shows all states in server order before the new book, then refreshes on a talk-only change", async () => {
	const b = builderServer([]);
	const drafts = ["thinking", "say", "open", "failed"].map((state, i) => ({
		id: uuid(80 + i),
		from,
		state,
		topic: "Water every day",
		title: state === "open" ? "Water log" : undefined,
		question: state === "say" ? "How often?" : undefined,
	}));
	const more = b.server.more;
	b.server.more = (method, parts, query, body) =>
		parts.length
			? more?.(method, parts, query, body)
			: Response.json({ spaces: [], archived: 0, drafts });
	await f.start({ over: b, at: null });
	const books = () => [...f.page.container.querySelectorAll(".space-book")];
	expect(books().map((one) => one.getAttribute("href"))).toEqual([
		...drafts.map(({ id }) => hrefFor("space", `new:${id}`)),
		null,
	]);
	expect(books()[0]?.textContent).toContain("Scout is making one");
	expect(books()[0]?.textContent).toContain("Water every day");
	expect(books()[1]?.textContent).toContain("How often?");
	expect(books()[2]?.textContent).toContain("Water log");
	expect(books()[2]?.textContent).toContain("A drawing is waiting for you");
	expect(books()[3]?.textContent).toContain("Not done");
	expect(books()[3]?.textContent?.match(/Water every day/g)).toHaveLength(1);
	expect(books()[3]?.textContent).toContain("Requested by Scout");
	drafts.shift();
	await f.page.act(() => f.book.talks.changed([key]));
	await f.until(() => books().length === 4, "updated shelf");
});

for (const width of [390, 1280])
	test(`a draft link at ${width} opens its own talk, answers there, builds and follows the moved rows`, async () => {
		const b = builderServer();
		dispatch(b);
		b.say("How often?", key);
		await f.start({ over: b, at: key, width });
		expect(f.said()).toContain("How often?");
		expect(b.server.calls.map((c) => c.path)).not.toContain(`spaces/${key}`);
		await f.tell("Every day");
		expect(b.asks()[0]).toMatchObject({ draft, text: "Every day" });
		expect(b.asks()[0]).not.toHaveProperty("space");
		expect(b.rows("new")).toHaveLength(0);
		const text = `Ask Scout: ${"walk ".repeat(50)}tomorrow`;
		b.draw(
			{
				waiting: "button",
				also: {
					added: [],
					pages: [],
					kinds: [],
					here: ["1", "2", "3", "4", "5", text],
				},
			},
			key,
		);
		await f.told(key);
		expect(f.find(".space-yes")?.textContent).toContain(
			"This button speaks in your name",
		);
		expect(f.find(".space-yes")?.textContent).toContain("Discard draft");
		expect(f.find(".space-here")?.textContent).toContain(text);
		expect(f.find(".space-here details:not([open])")).toBeNull();
		await f.press("Change something");
		expect(document.activeElement).toBe(f.box());
		await f.press("Build it like this");
		await f.settle(10);
		const own = f.book.talks.of(null);
		const id = b.live(key);
		await f.told(key);
		await f.until(() => currentRoute().key === id, "the Space that came of it");
		expect(f.book.talks.of(null)).toBe(own);
		expect(f.book.talks.of(id).turns.length).toBe(4);
	});

test("the path form opens the draft too, keeps unsent words after a reload and goes back to the shelf", async () => {
	const b = builderServer();
	dispatch(b);
	b.say("How often?", key);
	setRouting("/app");
	window.history.replaceState(null, "", `/app/space/${key}`);
	await f.start({ over: b, at: currentRoute().key ?? null });
	expect(f.said()).toContain("How often?");
	await f.type(".space-helper textarea", "Once");
	await f.start({ over: b, at: key });
	expect(f.box()?.value).toBe("Once");
	expect(f.book.talks.of(null).text).toBe("");
	await f.press("Put the Helper away");
	expect(currentRoute()).toEqual({ pane: "space" });
});

test("a draft that has ended leads back to the shelf, never to another new Space", async () => {
	await f.start({ at: key });
	expect(f.text()).toContain("This draft is no longer here.");
	expect(f.find(`a[href="${hrefFor("space")}"]`)).not.toBeNull();
	expect(f.box()).toBeNull();
	expect(f.book.talks.on).toBe(true);
});

test("only a finished draft offers to discard, and it leaves the talk even without a socket", async () => {
	const b = builderServer();
	const plan = dispatch(b);
	await f.start({ over: b, at: key });
	expect(f.text()).not.toContain("Discard draft");
	b.fail("no_idea", {}, key);
	await f.told(key);
	expect(f.said()).toContain("Discard draft");
	await f.press("Discard draft");
	await f.until(
		() => f.text().includes("This draft is no longer here."),
		"discarded draft",
	);
	expect(
		b.server.calls.find((call) => call.path === "spaces/talk/discard")?.body,
	).toMatchObject({ draft, last: plan.id, state: "failed" });
	expect(f.box()).toBeNull();
});

test("discarding a stale question shows the new drawing before a second press", async () => {
	const b = builderServer();
	dispatch(b);
	b.say("Which day?", key);
	await f.start({ over: b, at: key });
	dispatch(b);
	const next = b.draw({}, key);
	await f.press("Discard draft");
	await f.wait("There will be a page for your walks.");
	expect(f.toast()).toContain(
		"This has just changed. Look again before you press.",
	);
	expect(b.server.writes()).toHaveLength(1);
	await f.press("Discard draft");
	await f.wait("This draft is no longer here.");
	expect(b.server.writes().at(-1)?.body).toEqual({
		draft,
		last: next.id,
		state: "open",
		mark: next.mark,
	});
});

for (const reason of ["busy", "signed out", "live"])
	test(`a discard never asks him to repeat a refused press: ${reason}`, async () => {
		const b = builderServer();
		dispatch(b);
		b.draw({}, key);
		await f.start({ over: b, at: key });
		if (reason === "busy") b.step("join", key);
		else if (reason === "live") b.live(key);
		else b.server.bar = 401;
		await f.press("Discard draft");
		await f.settle(30);
		expect(f.toast()).not.toContain("No answer came");
		if (reason === "busy")
			expect(f.toast()).toContain("It is still at something else here");
		if (reason === "signed out")
			expect(f.toast()).toContain("The sign-in has ended");
		if (reason === "live") expect(f.book.talks.open?.talk.space).not.toBe(key);
	});

test("a discard that was done though its answer is lost says nothing of pressing again", async () => {
	const b = builderServer();
	dispatch(b);
	b.draw({}, key);
	await f.start({ over: b, at: key });
	b.server.lose = 1;
	await f.press("Discard draft");
	await f.wait("This draft is no longer here.");
	expect(f.toast()).not.toContain("No answer came");
});

test("a discard met by a passing 404 says so, for the draft is still there", async () => {
	const b = builderServer();
	dispatch(b);
	b.draw({}, key);
	await f.start({ over: b, at: key });
	const { more } = b.server;
	b.server.more = (method, parts, q, body) => {
		if (parts[1] !== "discard") return more?.(method, parts, q, body);
		b.server.more = more;
		return Response.json({ error: "Not found." }, { status: 404 });
	};
	await f.press("Discard draft");
	await f.settle(30);
	expect(f.toast()).toContain("No answer came");
	expect(f.book.talks.open?.talk.state).toBe("ready");
});

for (const elsewhere of [false, true])
	test(`a confirmed discard ends retries, including after a reconnect (another page: ${elsewhere})`, async () => {
		const b = builderServer();
		dispatch(b);
		b.draw({}, key);
		await f.start({ over: b, at: key });
		if (elsewhere) {
			const more = b.server.more;
			b.server.more = (m, parts, q, body) =>
				q.get("draft") === draft
					? Response.json(
							{ error: "Not found.", discarded: true },
							{ status: 404 },
						)
					: more?.(m, parts, q, body);
			await f.told(key);
		} else await f.press("Discard draft");
		await f.wait("This draft is no longer here.");
		const reads = () =>
			b.server.calls.filter(
				({ path }) => path.includes(draft) || path.startsWith("spaces/plans/"),
			);
		const before = reads();
		await f.page.act(() => f.book.again());
		await f.settle(20);
		expect(reads()).toEqual(before);
	});

test("a question can be put away without answering it", async () => {
	const b = builderServer();
	dispatch(b);
	b.say("Which day?", key);
	await f.start({ over: b, at: key });
	expect(f.said()).toContain("Discard draft");
	await f.type(".space-helper textarea", "Monday");
	await f.press("Discard draft");
	await f.until(
		() => f.text().includes("This draft is no longer here."),
		"discarded question",
	);
	expect(f.text()).toContain("Monday");
	expect(b.asks()).toHaveLength(0);
});

test("a failed draft says why and takes another request there", async () => {
	const b = builderServer();
	dispatch(b);
	b.fail("no_idea", {}, key);
	await f.start({ over: b, at: key });
	expect(f.said()).toContain("I cannot think of a way to do that.");
	await f.press("Another way");
	expect(document.activeElement).toBe(f.box());
	await f.tell("Just a cup count");
	expect(b.asks()[0]).toMatchObject({ draft, text: "Just a cup count" });
	expect(f.said()).toContain("Thinking of a way");
});

test("the versions say who asked the Helper", async () => {
	const b = builderServer();
	Object.assign(b.history(uuid(1))[0] ?? {}, { from });
	await f.start({ over: b });
	await f.page.click(f.button("More", ".space-head"));
	await f.settle(5);
	await f.page.click(f.button("How it looked before"));
	await f.until(() => f.find(".space-versions"), "the list");
	expect(f.find(".space-versions")?.textContent).toContain(
		"Scout asked the Helper to make this",
	);
});
