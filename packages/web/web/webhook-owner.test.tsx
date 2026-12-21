import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { APP_PROTOCOL_VERSION, type ConfigView } from "../src/api-types.ts";
import { Toaster } from "./components/toaster.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import WebhooksPage from "./pages/webhooks.tsx";

const config: ConfigView = {
	title: "Console",
	tier: "owner",
	panes: ["rooms", "webhooks"],
	timeZone: "UTC",
	look: "modern",
	app: {
		surface: "app",
		protocol: "test",
		openCoordinator: true,
		taskWorkspace: true,
	},
};
const hook = {
	id: "notify",
	name: "Alerts",
	agent: "guide",
	agentDisplayName: "Merlin",
	createdBy: "owner",
	created: new Date(0).toISOString(),
	lastUsed: null,
	expiresAt: null,
	once: false,
};
let page: TestPage;
let recipient: { displayName: string; isMe: boolean } | undefined;
let respond: () => Promise<Response>;
const writes: { path: string; method: string; body: unknown }[] = [];
const reads: string[] = [];
let restore: () => void;
beforeAll(async () => {
	page = await openPage();
});
afterEach(async () => {
	await page.render(null);
	restore();
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});
function login(principal: string) {
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: "Owner",
		uploads: { perMessage: 3, maxBytes: 100 },
	});
}
async function boot(tier: ConfigView["tier"] = "owner", other = true) {
	login("one");
	store.dispatch({
		type: "rooms_loaded",
		rooms: [
			{
				key: "app:agent.guide",
				kind: "agent",
				name: "guide",
				displayName: "Merlin",
				fixedEntry: true,
				readOnly: false,
				home: true,
				mode: { yolo: false, longRunning: false },
				typing: false,
				stoppable: false,
			},
		],
	});
	writes.length = reads.length = 0;
	recipient = other ? { displayName: "Alex", isMe: false } : undefined;
	respond = async () => new Response(null, { status: 204 });
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = String(input);
		reads.push(path);
		const pin = new Headers(init?.headers).get("x-task-principal");
		if (pin !== store.getState().principal?.id)
			return Response.json({}, { status: 403 });
		if (init?.method && init.method !== "GET") {
			writes.push({
				path,
				method: init.method,
				body: init.body ? JSON.parse(String(init.body)) : null,
			});
			return respond();
		}
		if (path === "api/webhooks" || path === "api/agents/guide/webhooks")
			return Response.json({
				webhooks: [
					{ ...hook, createTask: !!recipient, taskRecipient: recipient },
				],
			});
		if (path.startsWith("api/tasks?")) {
			if (!new URLSearchParams(path.split("?")[1]).has("limit"))
				return Response.json({}, { status: 400 });
			return Response.json({
				tasks: [{ id: "old", title: "Last week", status: "archived" }],
				more: false,
				rules: [],
			});
		}
		if (path === "api/tasks/old/webhooks")
			return Response.json({ webhooks: [], unread: 0 });
		return Response.json({}, { status: 404 });
	}) as typeof fetch);
	restore = () => mock.mockRestore();
	await page.render(
		<ConfigContext.Provider value={{ ...config, tier }}>
			<WebhooksPage />
			<Toaster />
		</ConfigContext.Provider>,
	);
	await settle();
}
const get = (s: string) => page.container.querySelector<HTMLElement>(s);
const settle = () => page.act(() => Bun.sleep(20));
const button = (s: string) =>
	[...page.container.querySelectorAll("button")].find(
		(el) => el.textContent.trim() === s,
	) ?? null;
const click = async (s: string) => {
	await page.click(button(s));
	await settle();
};
const edit = async () => {
	expect(get(".hook-list")).toBeTruthy();
	await click("Set destination");
};
test("the other recipient stays named until an explicit takeover; no implicit changes", async () => {
	await boot();
	expect(get(".hook-list")?.textContent).toContain("Alex");
	await edit();
	expect(writes).toEqual([]);
	expect(button("Receive tasks myself")?.type).toBe("button");
	await page.act(() => {
		get(".hook-editor")?.dispatchEvent(
			new Event("submit", { bubbles: true, cancelable: true }),
		);
	});
	expect(writes).toEqual([]);
	await click("Receive tasks myself");
	expect(writes).toEqual([
		{
			method: "PATCH",
			path: "api/agents/guide/webhooks/notify",
			body: { createTask: true, takeOver: true },
		},
	]);
});
test("a conflict refreshes the recipient, never retries with takeOver", async () => {
	await boot("owner", false);
	await edit();
	respond = async () => {
		recipient = { displayName: "Sam", isMe: false };
		return Response.json({ error: "Conflict" }, { status: 409 });
	};
	await page.click(get('.hook-editor input[type="checkbox"]'));
	await click("Save");
	expect(writes.map((w) => w.body)).toEqual([{ createTask: true }]);
	expect(get(".hook-list")?.textContent).toContain("Sam");
	expect(get(".hook-editor [role=alert]")?.textContent).toContain("Conflict");
	expect(button("Receive tasks myself")?.type).toBe("button");
});
test("a different destination warns before POST and never calls DELETE or reopen", async () => {
	await boot();
	await edit();
	await page.click(get('.hook-editor input[value="task"]'));
	await settle();
	await page.click(get('[data-task="old"]'));
	expect(get(".hook-editor")?.textContent).toContain("old URL");
	expect(writes).toEqual([]);
	respond = async () => Response.json({ webhook: hook, url: "about:blank" });
	await click("Create new URL");
	expect(writes).toEqual([
		{
			path: "api/tasks/old/webhooks",
			method: "POST",
			body: { name: "Alerts", once: false },
		},
	]);
});
test("close and keep saving reports a late failure and reloads the list", async () => {
	await boot();
	await edit();
	const pending = Promise.withResolvers<Response>();
	respond = () => pending.promise;
	await page.click(get('.hook-editor input[type="checkbox"]'));
	await click("Save");
	await click("Close and keep saving");
	const count = reads.length;
	await page.act(() =>
		pending.resolve(Response.json({ error: "Refused" }, { status: 503 })),
	);
	await settle();
	expect(writes.map((w) => w.body)).toEqual([{ createTask: false }]);
	expect(reads.length).toBeGreaterThan(count);
	expect(get(".toaster")?.textContent).toContain("Refused");
});
test("changing owner drops the dialog and ignores the previous receipt", async () => {
	await boot();
	await edit();
	const pending = Promise.withResolvers<Response>();
	respond = () => pending.promise;
	await page.click(get('.hook-editor input[type="checkbox"]'));
	await click("Save");
	await page.act(() => login("two"));
	await page.act(() =>
		pending.resolve(Response.json({ error: "Old scope" }, { status: 503 })),
	);
	await settle();
	expect(get(".hook-editor")).toBeNull();
	expect(page.container.textContent).not.toContain("Old scope");
});
test("members cannot even load the owner's lists", async () => {
	await boot("member");
	expect(reads).toEqual([]);
	expect(get("[data-webhooks-page]")).toBeNull();
});
