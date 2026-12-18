import { expect, test } from "bun:test";
import type { ConfigView } from "../src/api-types.ts";
import type { BoardFixture } from "./task-board.test.tsx";
import { viewport } from "./workspace-fixture.tsx";

export function legacyCases(fixture: () => BoardFixture, config: ConfigView) {
	const settings: ConfigView = {
		...config,
		app: {
			protocol: "test",
			surface: "app",
			home: "chats",
			openCoordinator: true,
			taskWorkspace: true,
			legacyNavigation: true,
		},
	};
	for (const width of [390, 1280]) {
		test(`legacy navigation at ${width}: chat list, original room and ledger`, async () => {
			const { boot, page, find, gets, posts } = fixture();
			viewport(width);
			await boot(undefined, settings, true);
			expect(find(".chat-list")).not.toBeNull();
			expect(gets).toEqual([]);
			await page.click(find('.chat-list a[data-room="app:agent.guide"]'));
			expect(find(".room-head h1")?.textContent).toBe("The guide");
			if (width < 1024) await page.click(find('.room-head a[href="/app/"]'));
			await page.click(find('.chats-top a[href="/app/tasks"]'));
			expect(find(".task-index")?.textContent).toContain("Write copy");
			expect(find(".task-return")?.textContent).toContain("Back");
			await page.click(find(".task-return"));
			expect(find(".chat-list")).not.toBeNull();
			await page.click(find('.chats-top a[href="/app/tasks"]'));
			await page.click(find(".task-index .task-row"));
			expect(page.container.textContent).toContain("Reply B");
			expect(posts).toEqual([]);
		});
		test(`legacy navigation at ${width}: exact session bookmark`, async () => {
			const { boot, page, posts } = fixture();
			viewport(width);
			await boot("A /?#", settings);
			expect(page.container.textContent).toContain("Reply A /?#");
			expect(posts).toEqual([]);
		});
	}
}
