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
	b.ask("Track water", at);
	Object.assign(b.rows(at).at(-2) ?? {}, { from });
}
const gone = () => f.text().includes("This draft is no longer here.");
const question = () => {
	const b = builderServer();
	dispatch(b);
	b.say("How often?", key);
	return b;
};

for (const reload of [false, true])
	test(`a gone draft keeps the words he can copy or drop after ${reload ? "reload" : "sleep"}`, async () => {
		const b = question();
		await f.start({ over: b, at: key });
		await f.type(".space-helper textarea", "Then add tea");
		dispatch(b);
		b.draw({}, key);
		b.live(key);
		if (reload) await f.start({ over: b, at: key });
		else await f.page.act(() => f.book.again());
		await f.until(gone, "draft ended");
		expect(f.said()).toContain("Then add tea");
		expect(f.button("Copy", ".space-helper")).toBeDefined();
		expect(f.book.unsaved()).toBe(1);
		await f.press("Throw away");
		expect(f.said()).not.toContain("Then add tea");
		expect(f.book.unsaved()).toBe(0);
	});

test("one missed read recovers when he reopens the draft", async () => {
	const b = question();
	await f.start({ over: b, at: key });
	b.server.bar = 404;
	await f.told(key);
	b.server.bar = undefined;
	expect(gone()).toBe(true);
	await f.show(null);
	await f.show(key);
	await f.wait("How often?");
});

test("an open draft retries a missed read without another frame", async () => {
	const b = question();
	await f.start({ over: b, at: key });
	b.server.bar = 404;
	await f.told(key);
	b.server.bar = undefined;
	await f.settle(4300);
	expect(f.said()).toContain("How often?");
}, 8000);

for (const width of [390, 1280])
	test(`going live at ${width} leaves him typing until he asks to look`, async () => {
		const b = builderServer();
		dispatch(b);
		b.draw({}, key);
		await f.start({ over: b, at: key, width });
		await f.press("Build it like this");
		await f.settle(10);
		const field = f.box();
		field?.focus();
		await f.page.act(() => {
			field?.dispatchEvent(
				new CompositionEvent("compositionstart", { bubbles: true }),
			);
		});
		await f.type(".space-helper textarea", "Also te");
		const id = b.live(key);
		await f.told(key);
		expect(currentRoute().key).toBe(key);
		expect(f.box() === field && field?.isConnected).toBe(true);
		await f.wait("Have a look");
		await f.press("Have a look");
		await f.show(id);
		await f.settle(300);
		if (!f.box()) await f.enter();
		expect(f.box()?.value).toBe("Also te");
		await f.tell("Also tea");
		expect(b.asks()[0]).toMatchObject({ space: id, text: "Also tea" });
		expect(f.box()?.value).toBe("");
	});

test("when he is elsewhere the Spaces place follows the draft to its Space", async () => {
	const b = builderServer();
	dispatch(b);
	b.draw({}, key);
	await f.start({ over: b, at: key });
	await f.page.render(null);
	const id = b.live(key);
	await f.told(key);
	expect(f.book.last).toBe(id);
});

test("a direct draft link closes onto the shelf, never the previous site, and focuses the new book if its draft has gone", async () => {
	const b = question();
	await f.start({ over: b, at: key });
	await f.press("Put the Helper away");
	await f.show(null);
	expect(currentRoute()).toEqual({ pane: "space" });
	expect(document.activeElement === f.find("[data-helper-door]")).toBe(true);
});

for (const path of [false, true])
	test(`closing from the ${path ? "path" : "hash"} shelf restores its own entry and focuses that draft`, async () => {
		const b = question();
		const more = b.server.more;
		b.server.more = (method, parts, q, body) =>
			parts.length
				? more?.(method, parts, q, body)
				: Response.json({
						spaces: [],
						archived: 0,
						drafts: [
							{
								id: draft,
								state: "say",
								from,
								topic: "Track water",
								question: "How often?",
							},
						],
					});
		await f.start({ over: b, at: null });
		setRouting(path ? "/app" : undefined);
		window.history.replaceState({ original: true }, "", hrefFor("space"));
		const selector = `a[href="${hrefFor("space", key)}"]`;
		await f.show(uuid(1));
		await f.show(null);
		await f.page.click(f.find(selector));
		await f.until(() => currentRoute().key === key, "draft");
		await f.show(key);
		await f.press("Put the Helper away");
		await f.until(() => !currentRoute().key, "shelf");
		await f.show(null);
		expect(window.history.state?.original).toBe(true);
		expect(document.activeElement === f.find(selector)).toBe(true);
	});

test("a preview and the return from it never open the Helper over the page", async () => {
	const b = builderServer();
	dispatch(b, uuid(1));
	b.draw({ waiting: "readers" });
	const more = b.server.more;
	const kept = b.server.space();
	kept.view = { ...kept.view, people: ["Kim"] };
	b.server.more = (m, parts, q, body) =>
		parts[1] === "shares"
			? Response.json({ people: [{ id: "p-kim", name: "Kim", sees: true }] })
			: parts[1] === "seen"
				? Response.json(
						parts[2]
							? { version: 1, rev: 1, answers: {}, failed: [], sources: {} }
							: { ...kept.view, by: "Owner" },
					)
				: more?.(m, parts, q, body);
	await f.start({ over: b, at: null, width: 390 });
	Object.assign(f.book.cards?.[0] ?? {}, { waiting: true, from });
	await f.show(uuid(1));
	expect(f.box()).not.toBeNull();
	await f.press("Back");
	await f.settle(300);
	await f.page.click(f.button("More", ".space-head"));
	await f.settle(5);
	await f.page.click(f.button("Who sees it"));
	await f.settle(30);
	await f.page.click(f.button("As Kim sees it", "dialog"));
	await f.until(() => f.find(".space-seen"), "preview");
	expect(f.box()).toBeNull();
	await f.page.click(f.find(".space-seen button"));
	await f.settle(30);
	expect(f.box()).toBeNull();
});
