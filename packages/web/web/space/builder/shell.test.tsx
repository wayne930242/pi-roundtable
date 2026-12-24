// The Helper in the shell itself: from the shelf to a Space that was not there before, on a desktop
// and on a phone, and the way out of it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { ConfigView } from "../../../src/api-types.ts";
import { tapFrame } from "../../lib/frame-taps.ts";
import {
	config,
	type SteadyFixture,
	steadyFixture,
} from "../../steady-fixture.tsx";
import { type BuilderServer, builderServer } from "./builder-fixture.ts";

let f: SteadyFixture;
let b: BuilderServer;
beforeAll(async () => {
	f = await steadyFixture();
	await import("../../pages/space.tsx");
	await import("../../components/pocket-panel.tsx");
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
const boot = async (width: number) => {
	b = builderServer();
	// Two, so that the shelf is not passed by.
	b.server.put({ name: "Reading" });
	await f.boot({
		path: "/app/space",
		width,
		settings,
		answer: (at, query, init) =>
			at.startsWith("api/pocket")
				? { notes: [], next: null, acts: [] }
				: at === "api/session"
					? { auth: "password", principal: { id: "owner", name: "owner" } }
					: b.server.answer(at, query, init),
	});
};
const tell = (talk: string[], ids: string[] = []) =>
	f.page.act(() => tapFrame({ type: "spaces", ids, talk }));
const press = async (text: string, scope = ".space-helper") =>
	f.page.click(await f.shown(`${scope} button`, text));
const gone = async (selector: string) => {
	const end = Date.now() + 2000;
	while (f.find(selector)) {
		if (Date.now() > end) throw new Error(`${selector} is still there`);
		await f.page.act(() => Bun.sleep(5));
	}
};
/** From the shelf to a build at work. */
const build = async () => {
	await f.page.click(await f.shown(".space-new"));
	await f.type(".space-helper textarea", "Something for my walks");
	await f.page.click(await f.shown('.space-helper [aria-label="Send"]'));
	await f.shown(".space-thinking");
	b.draw({}, "new");
	await tell(["new"]);
	await press("Build it like this");
	await f.shown(".space-steps");
};

test("on a desktop the Space that is made opens with the Helper beside it, and its notice has no way back", async () => {
	await boot(1280);
	await build();
	const made = b.live("new");
	await tell(["new", made], [made]);
	await f.shown('.space-tabs [aria-selected="true"]', "Walks");
	expect(window.location.pathname).toBe(`/app/space/${made}`);
	await f.shown("aside.space-helper", "Walks is ready and in use.");
	await f.shown("[data-fresh]", "Every walk you took");
	expect((await f.shown(".toast")).textContent).toBe("Walks is ready");
	await press("", ".space-helper-head");
	await gone("aside.space-helper");
});

test("on a phone it waits for him to go there", async () => {
	await boot(390);
	await build();
	const made = b.live("new");
	await tell(["new", made], [made]);
	await f.shown("dialog.space-helper", "Walks is ready and in use.");
	expect(window.location.pathname).toBe("/app/space");
	await press("Have a look");
	await gone("dialog.space-helper");
	await f.shown('.space-tabs [aria-selected="true"]', "Walks");
	expect(window.location.pathname).toBe(`/app/space/${made}`);
});

test("over a phone's page it goes with that page, and is back with it and its words", async () => {
	await boot(390);
	await f.page.click(await f.shown(".space-new"));
	await f.type(".space-helper textarea", "half a thought");
	await f.go("more");
	await f.shown(".steady-more, .page");
	expect(f.find("dialog.space-helper") === null).toBe(true);
	await f.go("space");
	expect(
		((await f.shown(".space-helper textarea")) as HTMLTextAreaElement).value,
	).toBe("half a thought");
});
