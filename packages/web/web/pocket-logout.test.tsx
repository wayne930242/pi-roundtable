import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { type PocketServer, pocketServer } from "./pocket-fixture.ts";
import {
	config,
	type SteadyFixture,
	steadyFixture,
} from "./steady-fixture.tsx";

let f: SteadyFixture;
let server: PocketServer;
const posted: string[] = [];
let submit: { mockRestore(): void };
beforeAll(async () => {
	f = await steadyFixture();
	await Promise.all([
		import("./pages/pocket.tsx"),
		import("./components/pocket-leave.tsx"),
	]);
	submit = spyOn(HTMLFormElement.prototype, "submit").mockImplementation(
		function (this: HTMLFormElement) {
			posted.push(this.getAttribute("action") ?? "");
		},
	);
});
afterAll(async () => {
	submit.mockRestore();
	await f.reset();
	localStorage.clear();
	await f.close();
});

const boot = async () => {
	server = pocketServer();
	posted.length = 0;
	await f.boot({
		width: 390,
		path: "/app/settings",
		settings: {
			...config,
			...(config.app && { app: { ...config.app, pocket: true } }),
		},
		answer: (path, query, init) =>
			path === "api/session"
				? { auth: "password", principal: { id: "owner", name: "owner" } }
				: server.answer(path, query, init),
	});
};
const settle = (ms: number) => f.page.act(() => Bun.sleep(ms));
const until = async (done: () => boolean, what: string) => {
	const end = Date.now() + 6000;
	while (!done()) {
		if (Date.now() > end) throw new Error(`never: ${what}`);
		await settle(10);
	}
};
const kept = () => JSON.stringify({ ...localStorage });
const jot = async (text: string) => {
	await f.go("pocket");
	await f.type(".pocket-quick textarea", text);
	await f.page.click(await f.shown(".pocket-quick button"));
	await f.go("settings");
};
const logOut = async () =>
	f.page.click(await f.shown("form[action='auth/logout'] button", "Log out"));
const answer = async (text: string) => {
	await f.page.click(await f.shown("dialog[open] button", text));
	await until(() => !document.querySelector("dialog[open]"), "answered");
};

test("logging out with nothing waiting asks nothing", async () => {
	await boot();
	await logOut();
	await until(() => posted.length === 1, "logged out");
	expect(document.querySelector("dialog[open]")).toBeNull();
});

test("logging out sends the notes that wait, and asks before it drops what cannot be sent", async () => {
	await f.reset();
	await boot();
	server.down = true;
	await jot("Written on the train");
	await logOut();
	const question = await f.shown("dialog[open]", "has not been sent");
	expect(question.textContent).toContain("1 note");
	await answer("Stay");
	expect(posted).toEqual([]);
	expect(kept()).toContain("on the train");

	// Back in reach, the same press sends the note and asks nothing.
	server.down = false;
	await logOut();
	await until(() => posted.length === 1, "logged out");
	expect([...server.notes.values()].map((one) => one.body)).toEqual([
		"Written on the train",
	]);
	expect(kept()).not.toContain("on the train");
});

test("what cannot be sent goes only when the person says so", async () => {
	await f.reset();
	await boot();
	server.down = true;
	await jot("One left behind");
	await jot("Another left behind");
	await logOut();
	await f.shown("dialog[open]", "2 notes have not been sent");
	await answer("Log out anyway");
	await until(() => posted.length === 1, "logged out");
	expect(kept()).not.toContain("left behind");
	expect(server.notes.size).toBe(0);
});
