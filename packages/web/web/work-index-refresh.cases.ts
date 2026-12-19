import { expect, test } from "bun:test";
import type { WorkFixture } from "./work-index.test.tsx";

export function workIndexRefreshCases(fixture: () => WorkFixture) {
	for (const denied of [false, true]) {
		test(`desktop home return keeps one history entry and focuses the draft (denied: ${denied})`, async () => {
			const { boot, config, find, json, page, shown, type } = fixture();
			window.history.replaceState(null, "", "/app/rooms");
			window.history.pushState(null, "", "/app/");
			await boot("/app/", config, 1024, (path) =>
				denied && path === "api/tasks" ? json({}, 403) : undefined,
			);
			const composer = await shown("[data-primary] .composer textarea");
			await type(".composer textarea", "Keep editing");
			const home = await shown(
				denied
					? ".split-list [role=alert] + button"
					: ".split-list .task-return",
			);
			const before = window.history.length;
			home.focus();
			await page.click(home);
			expect(window.history.length).toBe(before);
			expect(document.activeElement === composer).toBe(true);
			expect(find("[data-primary] .composer textarea") === composer).toBe(true);
			expect((composer as HTMLTextAreaElement).value).toBe("Keep editing");
			await page.act(() => window.history.back());
			await shown(".chat-list");
			expect(window.location.pathname).toBe("/app/rooms");
		});
	}
	test("the coordinator's direct room link still returns to home and Back restores the room", async () => {
		const { boot, config, page, shown } = fixture();
		const room = "/app/room/app%3Aagent.guide";
		await boot(room, config, 1440);
		await page.click(await shown(".split-list .task-return"));
		await shown("[data-primary] .composer");
		expect(window.location.pathname).toBe("/app/");
		await page.act(() => window.history.back());
		await shown(".room-back");
		expect(window.location.pathname).toBe(room);
	});
	test("home return in the phone drawer consumes only the drawer step", async () => {
		const { boot, page, shown, type } = fixture();
		await boot("/app/tasks");
		await page.click(await shown(".task-index .task-return"));
		const picture = await shown("[data-primary] .room-picture");
		await type(".composer textarea", "Mobile draft");
		picture.focus();
		await page.click(picture);
		await page.click(await shown(".switcher-panel .task-return"));
		await shown('.switcher[data-state="closed"]');
		expect(document.activeElement === picture).toBe(true);
		expect(
			((await shown(".composer textarea")) as HTMLTextAreaElement).value,
		).toBe("Mobile draft");
		await page.act(() => window.history.back());
		await shown(".task-index");
		expect(window.location.pathname).toBe("/app/tasks");
	});
}
