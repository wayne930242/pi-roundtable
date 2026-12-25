// The shell of a person who is no owner here and whom a Space is shared with.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ConfigView } from "../src/api-types.ts";
import { loadShell } from "./console.tsx";
import { type SpaceServer, spaceServer, uuid } from "./space/space-fixture.ts";
import {
	config,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
let server: SpaceServer;
beforeAll(async () => {
	f = await steadyFixture();
	await import("./pages/space.tsx");
	await import("./shared-shell.tsx");
});
afterEach(async () => {
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

const guest: ConfigView = {
	...config,
	tier: "member",
	panes: ["profile"],
	app: config.app && {
		surface: config.app.surface,
		protocol: config.app.protocol,
		spaces: true,
	},
};
const boot = async (
	path: string,
	{ width = 390, settings = guest, seeds = 2 } = {},
) => {
	server = spaceServer(
		Array.from({ length: seeds }, () => ({ more: { by: "Ann" } })),
	);
	await loadShell(settings);
	await f.boot({
		path,
		width,
		settings,
		answer: (at, query, init) =>
			at === "api/session"
				? { auth: "password", principal: { id: "owner", name: "owner" } }
				: server.answer(at, query, init),
	});
};
const places = () =>
	[...f.page.container.querySelectorAll(".steady-nav a")].map((one) =>
		one.getAttribute("data-root"),
	);
const until = async (what: () => unknown, told: string) => {
	const end = Date.now() + 2000;
	while (!what()) {
		if (Date.now() > end)
			throw new Error(`${told}: ${f.page.container.innerHTML.slice(0, 900)}`);
		await f.page.act(() => Bun.sleep(5));
	}
};

for (const width of [390, 1280])
	test(`at ${width}, he has the Spaces and More, and nothing of the rest`, async () => {
		await boot("/app/", { width });
		await f.shown(".space-book");
		expect(places()).toEqual(["space", "more"]);
		const page = f.page.container;
		expect(page.textContent).not.toContain("Shared with you");
		expect(page.querySelector(".space-new")).toBeNull();
		await f.page.click(await f.shown(`.space-book[href$="${uuid(2)}"]`));
		await f.shown('[data-el="entry"]');
		expect(window.location.pathname).toBe(`/app/space/${uuid(2)}`);
		await f.page.click(await f.shown('.steady-nav [data-root="more"]'));
		const rows = [...page.querySelectorAll(".more-rows a")];
		expect(rows.map((one) => one.getAttribute("href"))).toEqual([
			"/app/profile",
			"/app/settings",
			"/app/notices",
		]);
		await f.page.click(rows[1] ?? null);
		await until(() => window.location.pathname === "/app/settings", "settings");
		await f.shown("form[action='auth/logout'] button", "Log out");
	});

test("when the last one is stopped the shelf says so, and shows none of it", async () => {
	await boot("/app/space");
	await f.shown(".space-book");
	server.bar = 404;
	const { frameListeners } = await import("./lib/frame-taps.ts");
	await f.page.act(() => {
		for (const hear of frameListeners)
			hear({ type: "spaces", ids: [uuid(1), uuid(2)] });
	});
	await until(
		() => f.page.container.textContent.includes("No Space is shared with you"),
		"told",
	);
	expect(f.page.container.querySelector(".space-book")).toBeNull();
	expect(f.page.container.textContent).not.toContain("Health");
});

test("one with no share has no place for it, and his page asks nothing about Spaces", async () => {
	const { spaces: _, ...app } = guest.app ?? { surface: "app", protocol: "" };
	await boot("/app/space", { settings: { ...guest, app } });
	await until(() => f.page.container.textContent.length > 0, "a page");
	expect(f.page.container.querySelector(".space-shelf")).toBeNull();
	expect(
		f.page.container.querySelector('a[href="/app/space"], a[href="#/space"]'),
	).toBeNull();
	expect(server.calls).toEqual([]);
});
