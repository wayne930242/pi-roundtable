import { expect, test } from "bun:test";
import type { ConfigView } from "../src/api-types.ts";
import type { BoardFixture } from "./task-board.test.tsx";
import { viewport } from "./workspace-fixture.tsx";

export function taskShortcutCases(
	fixture: () => BoardFixture,
	config: ConfigView,
) {
	test("a status card goes back to the coordinator, an index selection goes back to the board", async () => {
		const { boot, page, find, click, posts, setRead, go } = fixture();
		const at = "2026-12-01T01:00:00Z";
		setRead((path) =>
			path === "api/tasks/status"
				? Response.json({
						cards: [
							{
								taskId: "brief",
								agent: "writer",
								conversationId: "B",
								assignmentVersion: 3,
								title: "Write copy",
								status: "idle",
								placement: 1,
								revision: 1,
								placedAt: at,
								updatedAt: at,
								readOnly: false,
							},
						],
					})
				: undefined,
		);
		viewport(390);
		await boot(undefined, config, true);
		await page.click(find(".task-status a"));
		expect(find(".page-back")?.getAttribute("aria-label")).toBe(
			"Back to The guide",
		);
		expect(find(".page-lead .lead-act")?.textContent).toBe("Complete");
		await click("Task actions");
		expect(find(".page-menu")?.textContent).not.toContain("Complete");
		expect(find(".page-menu")?.textContent).toContain("Archive");
		await click("Close");
		await go();
		await page.act(() => window.history.back());
		await click("Back to The guide");
		expect(window.location.pathname).toBe("/app/");
		await go();
		await page.click(find(".task-index .task-row"));
		await click("Back to Tasks");
		expect(window.location.pathname).toBe("/app/tasks");
		expect(posts).toEqual([]);
	});
	test("the previous assignment cannot acquire a primary action for the current knight", async () => {
		const { boot, find, posts } = fixture();
		await boot("past");
		expect(!!find(".page-lead .lead-act")).toBe(false);
		expect(posts).toEqual([]);
	});
}
