import { expect, test } from "bun:test";
import type { WorkFixture } from "./work-index.test.tsx";
import { viewport } from "./workspace-fixture.tsx";

/** The work as a drawer over a room, on a host whose workspace lists no coordinator. */
export function workDrawerCases(fixture: () => WorkFixture) {
	for (const width of [390, 1023]) {
		test(`a room avatar at ${width} opens work; Back and resize preserve the draft`, async () => {
			const { bootRoom, shown, page, type, find, reply, posts } = fixture();
			await bootRoom(width);
			await type(".composer textarea", "keep this draft");
			const picture = await shown(".room-picture");
			picture.focus();
			await page.click(picture);
			expect((await shown(".switcher-panel .task-row")).textContent).toContain(
				reply.text,
			);
			await page.act(() => window.history.back());
			await shown('.switcher[data-state="closed"]');
			expect(document.activeElement === picture).toBe(true);
			await page.act(() => viewport(1024));
			await shown(".split-list .task-row");
			expect(!!find(".room-picture")).toBe(false);
			await page.act(() => {
				// Prime happy-dom's newly subscribed media queries before shrinking.
				window.dispatchEvent(new Event("resize"));
				viewport(width);
			});
			await shown(".room-picture");
			expect((find(".composer textarea") as HTMLTextAreaElement).value).toBe(
				"keep this draft",
			);
			expect(posts).toEqual([]);
		});
	}
	for (const [room, host] of [
		["app:agent.scribe", false],
		["app:inbox.one", true],
	] as const) {
		test(`the same work list replaces both switchers for ${room} and survives 1023/1024`, async () => {
			const { bootRoom, config, find, openSource, page, posts, reply, shown } =
				fixture();
			await bootRoom(
				1440,
				undefined,
				room,
				host
					? { ...config, kinds: [{ kind: "inbox", label: "Inbox" }] }
					: config,
			);
			const rail = await shown(".split-list");
			expect(!!rail.querySelector(".chat-list, .room-list")).toBe(false);
			expect((await shown(".split-list .task-row")).textContent).toContain(
				reply.text,
			);
			// happy-dom initializes a new MediaQueryList listener to false, not its actual match.
			await page.act(() => {
				window.dispatchEvent(new Event("resize"));
				viewport(1023);
			});
			const picture = await shown(".room-picture");
			picture.focus();
			await page.click(picture);
			expect((await shown(".switcher-panel .task-row")).textContent).toContain(
				reply.text,
			);
			expect(document.activeElement === find(".switcher-panel")).toBe(true);
			await page.act(() => window.history.back());
			await shown('.switcher[data-state="closed"]');
			expect(document.activeElement === picture).toBe(true);
			await page.act(() => viewport(1024));
			await shown(".split-list .task-row");
			expect(!!find(".room-picture")).toBe(false);
			await openSource();
			expect(posts).toEqual([]);
		});
	}

	test("right swipe on a room opens work, not the list of rules; a pick removes the drawer's own history step", async () => {
		const { bootRoom, find, openSource, page, shown, type } = fixture();
		await bootRoom();
		const surface = await shown(".room-scroll");
		await type(".composer textarea", "room draft");
		await page.act(() => {
			for (const [type, clientX] of [
				["pointerdown", 40],
				["pointermove", 200],
				["pointermove", 252],
				["pointerup", 252],
			] as const)
				surface.dispatchEvent(
					new PointerEvent(type, {
						pointerType: "touch",
						pointerId: 1,
						bubbles: true,
						clientX,
						clientY: 300,
					}),
				);
		});
		await shown('.switcher[data-state="open"] .task-row');
		await openSource();
		expect((find("textarea") as HTMLTextAreaElement).value).toBe("");
		await page.act(() => window.history.back());
		await shown(".composer textarea");
		expect((find("textarea") as HTMLTextAreaElement).value).toBe("room draft");
		expect(!!find('.switcher[data-state="open"]')).toBe(false);
	});

	for (const status of [200, 500])
		test(`the ${status} empty source list cannot be filled with rooms or rules`, async () => {
			const { agent, bootRoom, choices, empty, json, shown } = fixture();
			await bootRoom(1440, (path) =>
				path === "api/tasks/sources" ? json(empty, status) : undefined,
			);
			const rail = await shown(".split-list .task-index");
			expect(choices(rail).join(" ")).not.toContain(agent.displayName);
			expect(
				!!rail.querySelector(
					status === 500 ? '[role="alert"]' : '[role="status"]',
				),
			).toBe(true);
		});
}
