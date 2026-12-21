import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { APP_PROTOCOL_VERSION, type ConfigView } from "../src/api-types.ts";
import { AgentWebhooks } from "./components/agent-webhooks.tsx";
import { Toaster } from "./components/toaster.tsx";
import { WebhookReceipts } from "./components/webhook-receipts.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { LogoutForm } from "./pages/logout.tsx";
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
	agentDisplayName: "Guide",
	createdBy: "owner",
	created: new Date(0).toISOString(),
	lastUsed: null,
	expiresAt: null,
	once: false,
};
const room = { ...hook, id: "room", agent: "old", agentDisplayName: "Old" };
const taskHook = { ...hook, id: "task-hook" };
let page: TestPage;
let roomHooks: (typeof hook)[];
let readingRoom: Promise<Response> | undefined;
let taskHooks: (typeof hook)[];
let cookie: string | undefined;
const pins: (string | null)[] = [];
let recipient: { displayName: string; isMe: boolean } | undefined;
let respond: () => Promise<Response>;
const writes: { path: string; method: string; body: unknown }[] = [];
const reads: string[] = [];
let restore: () => void;
beforeAll(async () => {
	page = await openPage();
});
afterEach(async () => {
	for (const dismiss of page.container.querySelectorAll(".toaster button"))
		await page.click(dismiss);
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
async function render(value: ConfigView, agent: boolean | string = false) {
	await page.render(
		<ConfigContext.Provider value={value}>
			{agent ? (
				<AgentWebhooks agent={agent === true ? "old" : agent} />
			) : (
				<WebhooksPage />
			)}
			<WebhookReceipts />
			<LogoutForm auth="password" />
			<Toaster />
		</ConfigContext.Provider>,
	);
	await settle();
}
async function boot(
	tier: ConfigView["tier"] = "owner",
	other = true,
	agent = false,
) {
	login("one");
	store.dispatch({
		type: "rooms_loaded",
		rooms: [
			{
				key: "app:agent.guide",
				kind: "agent",
				name: "guide",
				displayName: "Guide",
				fixedEntry: true,
				readOnly: false,
				home: true,
				mode: { yolo: false, longRunning: false },
				typing: false,
				stoppable: false,
			},
			{
				key: "app:agent.old",
				kind: "agent",
				name: "old",
				displayName: "Old",
				readOnly: false,
				home: false,
				mode: { yolo: false, longRunning: false },
				typing: false,
				stoppable: false,
			},
		],
	});
	writes.length = reads.length = pins.length = 0;
	cookie = undefined;
	roomHooks = [room];
	readingRoom = undefined;
	taskHooks = [];
	recipient = other ? { displayName: "Alex", isMe: false } : undefined;
	respond = async () => new Response(null, { status: 204 });
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = String(input);
		reads.push(path);
		const pin = new Headers(init?.headers).get("x-task-principal");
		if (init?.method && init.method !== "GET") pins.push(pin);
		if (pin !== (cookie ?? store.getState().principal?.id))
			return Response.json({}, { status: 404 });
		if (init?.method && init.method !== "GET") {
			writes.push({
				path,
				method: init.method,
				body: init.body ? JSON.parse(String(init.body)) : null,
			});
			return respond();
		}
		if (path === "api/agents/old/webhooks")
			return readingRoom ?? Response.json({ webhooks: roomHooks });
		if (path === "api/webhooks" || path === "api/agents/guide/webhooks")
			return Response.json({
				webhooks: [
					{ ...hook, createTask: !!recipient, taskRecipient: recipient },
					...(path === "api/webhooks" ? roomHooks : []),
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
			return Response.json({ webhooks: taskHooks, unread: 0 });
		return Response.json({}, { status: 404 });
	}) as typeof fetch);
	restore = () => mock.mockRestore();
	await render({ ...config, tier }, agent);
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
const visible = () => !!get('dialog[open] input[aria-label="Webhook URL"]');
async function disconnect() {
	await page.act(() =>
		store.dispatch({ type: "connection", status: "reconnecting" }),
	);
	expect(get(".mcp-url")).toBeNull();
	expect(get(".hook-editor")).toBeNull();
}
async function ready(owner = "one") {
	await page.act(() => login(owner));
	await settle();
}
async function startSave() {
	await boot();
	button("Set destination")?.focus();
	await edit();
	await page.click(get('.hook-editor input[value="task"]'));
	await settle();
	await page.click(get('[data-task="old"]'));
	const pending = Promise.withResolvers<Response>();
	respond = () => pending.promise;
	await click("Create new URL");
	expect(writes.map((w) => w.method)).toEqual(["POST"]);
	return async (error?: string, revoked = false) => {
		if (!error && !revoked) taskHooks = [taskHook];
		await page.act(() =>
			pending.resolve(
				error
					? Response.json({ error }, { status: 503 })
					: Response.json({ webhook: taskHook, url: "about:blank" }),
			),
		);
		await settle();
	};
}
for (const dismiss of ["Done", "header"]) {
	test(`closing a replacement URL via ${dismiss} returns focus to the original action`, async () => {
		const finish = await startSave();
		await finish();
		expect(visible()).toBe(true);
		const close =
			dismiss === "Done"
				? button("Done")
				: get("dialog[open] .sheet-head button");
		close?.focus();
		await page.click(close);
		await settle();
		expect(visible()).toBe(false);
		expect(document.activeElement === button("Set destination")).toBe(true);
	});
}

test("a URL dismissed on another route cannot pull focus back", async () => {
	const finish = await startSave();
	await finish();
	const href = location.href;
	try {
		history.replaceState(null, "", "/away");
		button("Done")?.focus();
		await click("Done");
		expect(document.activeElement === button("Set destination")).toBe(false);
	} finally {
		history.replaceState(null, "", href);
	}
});

test("a newer sheet keeps focus when the URL goes away", async () => {
	const finish = await startSave();
	await finish();
	const layer = document.createElement("dialog");
	const control = document.createElement("button");
	layer.append(control);
	document.body.append(layer);
	try {
		layer.showModal();
		control.focus();
		await click("Done");
		expect(document.activeElement === control).toBe(true);
	} finally {
		layer.remove();
	}
});
for (const when of ["before", "during", "after"]) {
	test(`a POST that finishes ${when} reconnect shows its URL once for the same owner`, async () => {
		const finish = await startSave();
		if (when === "before") {
			await finish();
			expect(visible()).toBe(true);
		} else if (when === "after") await click("Close and keep saving");
		await disconnect();
		if (when === "during") await finish();
		expect(get(".mcp-url")).toBeNull();
		await ready();
		if (when === "after") await finish();
		expect(visible()).toBe(true);
		expect(get(".hook-list")?.textContent).toContain("Last week");
		button("Done")?.focus();
		await click("Done");
		expect(
			document.activeElement === get(".hook-list > .card-head > button"),
		).toBe(true);
		await disconnect();
		await ready();
		expect(visible()).toBe(false);
		expect(writes).toHaveLength(1);
	});
}
test("a reconnect during the header close animation cannot reopen a dismissed URL", async () => {
	const finish = await startSave();
	await finish();
	await page.click(get("dialog[open]:has(.mcp-url) .sheet-head button"));
	await disconnect();
	await ready();
	expect(visible()).toBe(false);
});
test("a receipt revoked while offline cannot return after another ready", async () => {
	const finish = await startSave();
	await finish();
	expect(visible()).toBe(true);
	await disconnect();
	taskHooks = [];
	await ready();
	expect(visible()).toBe(false);
	taskHooks = [taskHook];
	await ready();
	expect(visible()).toBe(false);
});
test("a hook revoked before a closed editor receives its response stays gone", async () => {
	const finish = await startSave();
	await click("Close and keep saving");
	await finish(undefined, true);
	expect(visible()).toBe(false);
	expect(writes).toHaveLength(1);
});
test("a different cookie cannot claim a delayed URL on reconnect", async () => {
	const finish = await startSave();
	await click("Close and keep saving");
	await disconnect();
	await ready();
	cookie = "two";
	await finish();
	expect(visible()).toBe(false);
	cookie = "one";
	await ready();
	expect(visible()).toBe(false);
});
test("a delayed failure waits for the same owner, even if the editor already closed", async () => {
	const finish = await startSave();
	await click("Close and keep saving");
	await disconnect();
	await finish("Not saved");
	expect(get(".toaster")?.textContent).not.toContain("Not saved");
	await ready();
	expect(get(".toaster")?.textContent).toContain("Not saved");
	await ready("two");
	expect(get(".toaster")?.textContent).not.toContain("Not saved");
	expect(writes).toHaveLength(1);
});
const boundaries = [
	"account",
	"gate",
	"closed",
	"logout",
	"workspace",
	"pagehide",
];
async function crossBoundary(boundary: string, agent = false) {
	if (boundary === "logout") {
		const submit = spyOn(
			HTMLFormElement.prototype,
			"submit",
		).mockImplementation(() => {});
		try {
			await click("Log out");
			expect(submit).toHaveBeenCalledTimes(1);
		} finally {
			submit.mockRestore();
		}
	} else if (boundary === "workspace") {
		await render({ ...config, mountPath: "/another" }, agent);
		await render(config, agent);
	} else {
		await page.act(() => {
			if (boundary === "account") login("two");
			if (boundary === "closed")
				store.dispatch({ type: "connection", status: "closed" });
			if (boundary === "gate") {
				const step = {
					id: "step",
					label: "Step",
					required: true,
					open: { page: "step" },
				};
				store.dispatch({ type: "gate", steps: [step] });
				store.dispatch({ type: "gate", steps: [] });
			}
			if (boundary === "pagehide") window.dispatchEvent(new Event("pagehide"));
			if (boundary === "account" || boundary === "closed") login("one");
		});
	}
}
for (const boundary of boundaries) {
	test(`a late URL cannot cross a round trip through ${boundary}`, async () => {
		const finish = await startSave();
		await click("Close and keep saving");
		await crossBoundary(boundary);
		await finish();
		expect(visible()).toBe(false);
		await ready();
		expect(visible()).toBe(false);
	});
}
test("a visible receipt cannot cross a batched account switch", async () => {
	const finish = await startSave();
	await finish();
	expect(visible()).toBe(true);
	await crossBoundary("account");
	await settle();
	expect(visible()).toBe(false);
});
async function roomForm() {
	await page.click(get("details summary"));
	await page.click(get("details .card-head button"));
	await page.click(get('details dialog[open] input[type="checkbox"]'));
	await click("Continue");
}
const roomName = () =>
	page.container.querySelector<HTMLInputElement>("form input[maxlength='80']");
const roomExpiry = () =>
	page.container.querySelector<HTMLSelectElement>("form select");
async function nameRoom() {
	await page.act(() => {
		const field = roomName();
		if (!field) throw new Error("missing room name field");
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(field, "Build");
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
async function draftRoom() {
	await boot("owner", true, true);
	await nameRoom();
	await page.act(() => {
		const expiry = roomExpiry();
		if (!expiry) throw new Error("missing expiry");
		expiry.value = "60";
		expiry.dispatchEvent(new Event("change", { bubbles: true }));
	});
	expect(roomName()?.value).toBe("Build");
	expect(roomExpiry()?.value).toBe("60");
}
test("only a confirmed reconnect in the same open knight sheet restores unsent fields", async () => {
	await draftRoom();
	await disconnect();
	expect(roomName()).toBeNull();
	const pending = Promise.withResolvers<Response>();
	readingRoom = pending.promise;
	await ready();
	expect(roomName()).toBeNull();
	readingRoom = undefined;
	await page.act(() => pending.resolve(Response.json({ webhooks: roomHooks })));
	await settle();
	expect(roomName()?.value).toBe("Build");
	expect(roomExpiry()?.value).toBe("60");
	expect(writes).toEqual([]);
	respond = async () => Response.json({ webhook: room, url: "about:blank" });
	await click("Make a webhook");
	expect(writes.map((w) => w.body)).toEqual([
		{ name: "Build", expiresInMinutes: 60 },
	]);
	button("Done")?.focus();
	await click("Done");
	expect(document.activeElement === roomName()).toBe(true);
	await disconnect();
	await ready();
	expect(roomName()?.value).toBe("");
	expect(roomExpiry()?.value).toBe("");
});
async function submitDraft() {
	await draftRoom();
	const pending = Promise.withResolvers<Response>();
	respond = () => pending.promise;
	roomName()?.focus();
	await page.act(() => roomName()?.form?.requestSubmit());
	return pending;
}
test("a refused save keeps keyboard focus on the knight name", async () => {
	const pending = await submitDraft();
	const focused =
		document.activeElement === roomName() && !roomName()?.disabled;
	await page.act(() =>
		pending.resolve(Response.json({ error: "Refused" }, { status: 503 })),
	);
	await settle();
	expect(page.container.textContent).toContain("Refused");
	expect(focused).toBe(true);
	expect(document.activeElement === roomName()).toBe(true);
});
test("Done returns to the focused action when a delayed URL outlives the knight sheet", async () => {
	const pending = await submitDraft();
	await render(config);
	await page.click(get("details summary"));
	const opener = get(".webhook-owner");
	opener?.focus();
	await page.act(() =>
		pending.resolve(Response.json({ webhook: room, url: "about:blank" })),
	);
	await settle();
	button("Done")?.focus();
	await click("Done");
	expect(document.activeElement === opener).toBe(true);
});
test("the same knight draft cannot be posted twice while a reconnect overlaps saving", async () => {
	const pending = await submitDraft();
	await disconnect();
	await ready();
	expect(button("Make a webhook")?.disabled).toBe(true);
	await page.act(() => {
		roomName()?.form?.dispatchEvent(
			new Event("submit", { bubbles: true, cancelable: true }),
		);
	});
	const made = { ...room, id: "new-room", name: "Build" };
	roomHooks.push(made);
	await page.act(() =>
		pending.resolve(Response.json({ webhook: made, url: "about:blank" })),
	);
	await settle();
	expect(writes).toHaveLength(1);
	expect(roomName()?.value).toBe("");
	expect(get('[data-webhook="new-room"]')?.textContent).toContain("Build");
	expect(visible()).toBe(true);
	button("Done")?.focus();
	await click("Done");
	expect(document.activeElement === roomName()).toBe(true);
});
test("a denied pinned POST clears the draft even if its owner reconnects later", async () => {
	await draftRoom();
	cookie = "two";
	await click("Make a webhook");
	cookie = "one";
	await disconnect();
	await ready();
	expect(roomName()?.value).toBe("");
	expect(roomExpiry()?.value).toBe("");
	expect(writes).toEqual([]);
});
for (const boundary of [
	...boundaries,
	"knight",
	"exit",
	"another owner",
	"denied",
]) {
	test(`an unsent knight draft cannot return across ${boundary}`, async () => {
		await draftRoom();
		await disconnect();
		if (boundary === "knight") await render(config, "guide");
		if (boundaries.includes(boundary)) await crossBoundary(boundary, true);
		if (boundary === "exit") await render(config);
		if (boundary === "another owner") {
			await ready("two");
			expect(roomName()?.value).toBe("");
		}
		if (boundary === "denied") {
			cookie = "two";
			await ready();
			expect(roomName()?.value).not.toBe("Build");
			cookie = "one";
		}
		await ready();
		await render(config, true);
		expect(roomName()?.value).toBe("");
		expect(roomExpiry()?.value).toBe("");
		expect(writes).toEqual([]);
	});
}
for (const agent of [false, true]) {
	const view = agent ? "knight sheet" : "other rooms";
	test(`${view} pins room creation and keeps its receipt through reconnect`, async () => {
		await boot("owner", true, agent);
		if (!agent) await roomForm();
		respond = async () => Response.json({ webhook: room, url: "about:blank" });
		await nameRoom();
		await click("Make a webhook");
		expect(pins).toEqual(["one"]);
		expect(writes).toEqual([
			{
				path: "api/agents/old/webhooks",
				method: "POST",
				body: { name: "Build" },
			},
		]);
		expect(visible()).toBe(true);
		await disconnect();
		await ready();
		expect(visible()).toBe(true);
		await ready("two");
		expect(visible()).toBe(false);
	});
	test(`${view} pins a stale revoke to the original login even when the cookie changes`, async () => {
		await boot("owner", true, agent);
		if (!agent) await page.click(get("details summary"));
		await page.click(get('[data-webhook="room"] button.danger'));
		cookie = "two";
		await page.click(get("dialog[open] button.danger"));
		await settle();
		expect(pins).toEqual(["one"]);
		expect(writes).toEqual([]);
		expect(get('dialog[open] [role="alert"]')).toBeTruthy();
	});
}
test("members cannot even load the owner's lists", async () => {
	await boot("member");
	expect(reads).toEqual([]);
	expect(get("[data-webhooks-page]")).toBeNull();
});
test("loss of admission ends the receipt even if another ready arrives", async () => {
	const finish = await startSave();
	await page.act(() => store.dispatch({ type: "forbidden" }));
	await finish();
	await ready();
	expect(visible()).toBe(false);
	expect(get(".hook-list")).toBeNull();
});
