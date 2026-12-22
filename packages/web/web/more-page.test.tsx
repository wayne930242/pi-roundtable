import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
	config,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
beforeAll(async () => {
	f = await steadyFixture();
});
afterEach(() => f.reset());
afterAll(() => f.close());

for (const width of [390, 1440])
	test(`More lists each destination once and opens the roster at ${width}`, async () => {
		if (!config.app) throw new Error("Missing app fixture");
		await f.boot({
			width,
			path: "/app/more",
			settings: {
				...config,
				app: { ...config.app, home: "chats" },
				panes: [
					...config.panes,
					"table",
					"presets",
					"skills",
					"notes",
					"webhooks",
					"connectors",
					"profile",
					"overview",
					"conversations",
				],
				pages: [
					{ id: "tools", place: "main", label: "Skills" },
					{ id: "reports", place: "settings", label: "Reports" },
				],
			},
		});
		const menu = await f.shown(".steady-more nav");
		const links = [...menu.querySelectorAll("a")];
		expect(links.map((a) => a.getAttribute("href")?.slice(5))).toEqual([
			"workspace",
			"schedules",
			"more/roster",
			"presets",
			"skills",
			"notes",
			"more/groups",
			"arrange",
			"webhooks",
			"connectors",
			"profile",
			"settings",
			"hidden",
			"overview",
			"conversations",
			"p/tools",
			"p/reports",
		]);
		const rows = [...menu.querySelectorAll("a, button")];
		expect(rows.length).toBe(links.length + 1);
		expect(
			new Set(
				rows.map((row) => row.querySelector("svg path")?.getAttribute("d")),
			).size,
		).toBe(rows.length);
		expect(
			new Set(rows.map((row) => row.querySelector("span")?.textContent)).size,
		).toBe(rows.length);
		await f.shown(".steady-more button", "New knight");
		await f.shown('.steady-more a[href="/app/schedules"]', "1");
		expect(menu.textContent).not.toContain("Blue pencil");
		await f.page.click(
			await f.shown('.steady-more a[href="/app/more/roster"]', "3"),
		);
		await f.shown(".steady-body button", "Blue pencil");
		await f.page.click(await f.shown('.work-back[href="/app/more"]'));
		await f.shown(".steady-more nav");
		await f.page.click(
			await f.shown('.steady-more a[href="/app/more/groups"]'),
		);
		await f.shown(".steady-body button", "New group");
		await f.shown(".topbar h1", "Groups");
	});

test("A non-chat workspace keeps archive access without offering hidden rooms", async () => {
	await f.boot({ path: "/app/more" });
	await f.shown('.steady-more a[href="/app/more/archive"]');
	expect(f.find('.steady-more a[href="/app/hidden"]')).toBeNull();
	expect(f.find('.steady-more a[href="/app/arrange"]')).toBeNull();
});
