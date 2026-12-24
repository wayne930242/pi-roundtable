// The place of Spaces in the shell: the fifth beside the notebook, on a phone and on a desktop, and
// how it goes from the shelf to a Space and back.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import type { ConfigView } from "../../src/api-types.ts";
import {
	config,
	desk,
	type SteadyFixture,
	steadyFixture,
} from "../steady-fixture.tsx";
import { type SpaceServer, spaceServer, uuid } from "./space-fixture.ts";

let f: SteadyFixture;
let server: SpaceServer;
beforeAll(async () => {
	f = await steadyFixture();
	await import("../pages/space.tsx");
	await import("../components/pocket-panel.tsx");
});
afterEach(async () => {
	await f.reset();
	localStorage.clear();
});
afterAll(() => f.close());

const settings: ConfigView = {
	...config,
	panes: ["rooms", "schedules"],
	app: config.app && { ...config.app, pocket: true, spaces: true },
};
const boot = (path: string, width: number, over = spaceServer([{}, {}])) => {
	server = over;
	return f.boot({
		path,
		width,
		settings,
		answer: (at, query, init) =>
			at.startsWith("api/pocket")
				? { notes: [], next: null, acts: [] }
				: at === "api/session"
					? { auth: "password", principal: { id: "owner", name: "owner" } }
					: server.answer(at, query, init),
	});
};
const places = () =>
	[...f.page.container.querySelectorAll(".steady-nav a")].map((one) =>
		one.getAttribute("data-root"),
	);
const here = () =>
	f.find('.steady-nav [aria-current="page"]')?.getAttribute("data-root");
const tap = async (root: string) =>
	f.page.click(await f.shown(`.steady-nav [data-root="${root}"]`));
const until = async (what: () => unknown, told: string) => {
	const end = Date.now() + 2000;
	while (!what()) {
		if (Date.now() > end) throw new Error(told);
		await f.page.act(() => Bun.sleep(5));
	}
};

test("Spaces are the fourth place of a phone's bar and the third of the rail; a host without them has no such place and asks nothing", async () => {
	await boot("/app/space", 390);
	await f.shown(".space-book");
	expect(places()).toEqual([
		"conversation",
		"tasks",
		"pocket",
		"space",
		"more",
	]);
	expect(here()).toBe("space");
	await f.resize(1440);
	expect(places()).toEqual(["conversation", "pocket", "space", "more"]);
	await f.reset();
	await f.boot({ width: 390, path: "/app/space", settings: config });
	await until(() => places().length > 0, "the bar");
	expect(places()).toEqual(["conversation", "tasks", "more"]);
	expect(f.find(".space-shelf")).toBeNull();
	expect(f.reads.filter((path) => path.startsWith("api/spaces"))).toEqual([]);
});

for (const width of [390, 1280])
	test(`at ${width}, a book opens over the shelf, keeps its page and words, and the place pressed in it goes back`, async () => {
		await boot("/app/space", width);
		await f.page.click(await f.shown(`.space-book[href$="${uuid(2)}"]`));
		await f.shown('[data-el="nums"]');
		expect(window.location.pathname).toBe(`/app/space/${uuid(2)}`);
		expect(here()).toBe("space");
		const note = await f.shown('[data-el="entry"] [name="note"]');
		await f.type('[data-el="entry"] [name="note"]', "half a thought");
		await tap("more");
		await f.shown(".steady-more, .page");
		await tap("space");
		expect(window.location.pathname).toBe(`/app/space/${uuid(2)}`);
		expect((await f.shown('[data-el="entry"] [name="note"]')) === note).toBe(
			true,
		);
		if (width > 1000) {
			await tap("space");
		} else await f.page.click(await f.shown(".space-head .icon-button"));
		await f.shown(".space-book");
		expect(window.location.pathname).toBe("/app/space");
	});

test("the only Space opens without its shelf the first time, and never drags him back in", async () => {
	await boot("/app/", 1280, spaceServer([{}]));
	await f.shown(".steady-nav");
	await tap("space");
	await f.shown('[data-el="nums"]');
	expect(window.location.pathname).toBe(`/app/space/${uuid(1)}`);
	await tap("space");
	await f.shown(".space-book");
	expect(window.location.pathname).toBe("/app/space");
});

test("another login sees nothing of the Space that was open", async () => {
	await boot(`/app/space/${uuid(1)}`, 1280);
	await f.shown('[data-el="nums"]');
	server.spaces.clear();
	await f.ready("someone-else");
	await until(() => !f.find('[data-el="nums"]'), "the old page");
	expect(f.page.container.textContent).not.toContain("1/31 07:12");
});

test("the conversation goes back to the entry it was left at", async () => {
	await boot("/app/", 1280);
	await f.go("room", desk.key);
	await f.shown(`.room[data-room="${desk.key}"] [data-mid]`);
	await tap("space");
	await f.shown(".space-book");
	await tap("conversation");
	await f.shown(`.room[data-room="${desk.key}"] [data-mid]`);
	expect(here()).toBe("conversation");
});

test("a logout asks before words that were not saved go, and leaves nothing of them once it may", async () => {
	const submit = spyOn(HTMLFormElement.prototype, "submit").mockImplementation(
		() => undefined,
	);
	const answer = async (text: string) => {
		await f.page.click(await f.shown("dialog[open] button", text));
		await until(() => !document.querySelector("dialog[open]"), "answered");
	};
	const logOut = async () =>
		f.page.click(await f.shown("form[action='auth/logout'] button", "Log out"));
	const kept = () => JSON.stringify({ ...localStorage });
	try {
		await boot(`/app/space/${uuid(1)}`, 390);
		await f.shown('[data-el="entry"] [name="note"]');
		await f.type('[data-el="entry"] [name="note"]', "half a thought");
		await f.go("settings");
		await logOut();
		await answer("Stay signed in");
		expect(submit).not.toHaveBeenCalled();
		expect(kept()).toContain("half a thought");
		await logOut();
		await answer("Log out anyway");
		await until(() => submit.mock.calls.length > 0, "logged out");
		expect(kept()).not.toContain("half a thought");
	} finally {
		submit.mockRestore();
	}
});
