import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import {
	APP_CLOSE_EXPIRED,
	APP_CLOSE_FORBIDDEN,
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	APPROVAL_PROTOCOL,
	type ApprovalServerFrame,
	type ConfigView,
	type GateStepView,
	type ManagedApprovalView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { api } from "./lib/api.ts";
import { store } from "./lib/app-store.ts";
import { loadKit } from "./lib/kit.ts";
import { notificationTap, resumeNotification } from "./lib/notification-tap.ts";
import { initialState } from "./lib/rooms.ts";
import {
	useConnection as currentConnection,
	setConnection,
} from "./lib/socket.ts";
import { closeWaitingList } from "./lib/waiting.ts";
import { LogoutForm } from "./pages/logout.tsx";

const base = new URL("http://localhost/console/");
const key = `rt-open:${base.pathname}`;
const steps: GateStepView[] = [
	{
		id: "name",
		required: true,
		label: "Choose a name",
		open: { page: "profile" },
	},
];
const config: ConfigView = {
	title: "Console",
	panes: ["rooms"],
	timeZone: "UTC",
	mountPath: "/console",
	app: { surface: "app", protocol: APP_PROTOCOL, approvals: APPROVAL_PROTOCOL },
};
const viewer = crypto.randomUUID();
const card: ManagedApprovalView = {
	kind: "managed",
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	origin: { kind: "web", room: "app:agent.one", seat: "one", turnId: "turn" },
	phase: "open",
	at: new Date().toISOString(),
	expiresAt: new Date(Date.now() + 600000).toISOString(),
	presenter: "Knight",
	requester: "Reader",
	message: "Send one notice",
};
const other = {
	...card,
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
};
class Socket {
	static readonly OPEN = 1;
	readyState = 1;
	onmessage?: (event: { data: string }) => void;
	onclose?: (event: { code: number }) => void;
	constructor() {
		socket = this;
	}
	send() {}
	close() {
		this.readyState = 3;
	}
}
let socket: Socket;
let page: TestPage;
let original: unknown;
let restore: () => void;
let reloads = 0;
let mounted = false;
const writes: string[] = [];
const selected = () =>
	page.container
		.querySelector("dialog[open] [data-approval]")
		?.getAttribute("data-approval");
const dialog = () => !!page.container.querySelector("dialog[open]");
const stored = () => sessionStorage.getItem(key);
const launch = (at = Date.now()) =>
	sessionStorage.setItem(key, JSON.stringify({ ref: card.ref, at }));
const settle = () => page.act(() => Bun.sleep(40));
async function says(frame: ApprovalServerFrame) {
	await page.act(() => socket.onmessage?.({ data: JSON.stringify(frame) }));
	await settle();
}
const ready = (gate: GateStepView[] = [], principal: string = viewer) =>
	says({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: "Owner",
		gate,
		approvals: true,
		uploads: { perMessage: 1, maxBytes: 12 },
	});
async function boot(gate: GateStepView[] = []) {
	const load = spyOn(api, "config").mockResolvedValue({ ...config, gate });
	try {
		resumeNotification(base);
		await page.render(<App />);
		mounted = true;
		await settle();
	} finally {
		load.mockRestore();
	}
}
async function unload() {
	if (!mounted) return;
	mounted = false;
	await page.act(() => {
		window.dispatchEvent(new Event("pagehide"));
		closeWaitingList();
	});
	await settle();
	await page.render(null);
	currentConnection().stop();
	setConnection(undefined);
	// Happy DOM does not replace the JS realm on reload. Simulate a fresh store,
	// retaining only this tab's sessionStorage, not the last socket's viewer.
	const state = store.getState();
	delete state.principal;
	delete state.approvals;
	Object.assign(state, initialState());
}
beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./components/sheet-hosts.tsx"),
		import("./components/host-ui.tsx"),
	]);
	original = globalThis.WebSocket;
	Reflect.set(globalThis, "WebSocket", Socket);
	Reflect.set(
		globalThis,
		"EventSource",
		class extends EventTarget {
			close() {}
		},
	);
});
afterAll(async () => {
	Reflect.set(globalThis, "WebSocket", original);
	await page.unmount();
	await releaseDom();
});
beforeEach(() => {
	history.replaceState(null, "", base.href);
	reloads = writes.length = 0;
	const reload = spyOn(window.location, "reload").mockImplementation(() => {
		reloads++;
	});
	const rooms = spyOn(api, "rooms").mockResolvedValue({
		rooms: [],
		pins: [],
		hidden: [],
		folders: [],
	});
	const get = spyOn(globalThis, "fetch").mockImplementation((async (
		url,
		init,
	) => {
		if (init?.method === "POST") writes.push(String(url));
		return url === "api/approvals"
			? Response.json({ cards: [other, card], native: [] })
			: new Response(null, { status: 404 });
	}) as typeof fetch);
	restore = () => {
		reload.mockRestore();
		rooms.mockRestore();
		get.mockRestore();
	};
});
afterEach(async () => {
	await unload();
	sessionStorage.removeItem(key);
	restore();
	expect(writes).toEqual([]);
});

test("credential refresh reloads before a ready frame: the next boot still consumes this tab's exact launch once", async () => {
	launch();
	await boot();
	await page.act(() => socket.onclose?.({ code: APP_CLOSE_EXPIRED }));
	expect(reloads).toBe(1);
	expect(stored()).not.toBeNull();
	await unload();
	await boot();
	await ready();
	expect(selected()).toBe(card.ref);
	expect(stored()).toBeNull();
	await unload();
	await boot();
	await ready();
	expect(dialog()).toBe(false);
});

test("finishing onboarding reloads the actual console, without spending the cold tap on the departing page", async () => {
	launch();
	await boot(steps);
	await ready(steps);
	expect(dialog()).toBe(false);
	await says({ type: "gate", steps: [] });
	expect(reloads).toBe(1);
	expect(dialog()).toBe(false);
	expect(stored()).not.toBeNull();
	for (const value of [viewer, card.message, card.generation, card.presenter])
		expect(stored()).not.toContain(value);
	await unload();
	await boot();
	await ready();
	expect(selected()).toBe(card.ref);
	expect(stored()).toBeNull();
});

test("a cleared config gate still reloads when the very first ready has no outstanding steps", async () => {
	launch();
	await boot(steps);
	await ready();
	expect(reloads).toBe(1);
	expect(dialog()).toBe(false);
	expect(stored()).not.toBeNull();
	await unload();
	await boot();
	await ready();
	expect(selected()).toBe(card.ref);
});

test("a delayed first ready cannot extend the original five-minute deadline", async () => {
	const start = Date.now() - 290000;
	launch(start);
	await boot();
	const now = spyOn(Date, "now").mockReturnValue(start + 300000);
	try {
		await ready();
	} finally {
		now.mockRestore();
	}
	expect(selected()).toBeUndefined();
	expect(stored()).toBeNull();
});

test("another mount and a second boot cannot renew the original deadline", async () => {
	const at = Date.now() - 290000;
	launch(at);
	resumeNotification(new URL("http://localhost/another/"));
	expect(stored()).not.toBeNull();
	await boot(steps);
	await ready(steps);
	await unload();
	expect(JSON.parse(stored() ?? "null")?.at).toBe(at);
	const now = spyOn(Date, "now").mockReturnValue(at + 300000);
	try {
		await boot();
		await ready();
	} finally {
		now.mockRestore();
	}
	expect(selected()).toBeUndefined();
	expect(stored()).toBeNull();
});

test("a changed account after the gate reload discards even a locator both accounts could read", async () => {
	launch();
	await boot(steps);
	await ready(steps);
	await unload();
	expect(stored()).not.toBeNull();
	await boot();
	await ready([], crypto.randomUUID());
	expect(stored()).toBeNull();
	await ready();
	expect(dialog()).toBe(false);
});

test("a warm tap supersedes the pending launch, including on another boot", async () => {
	launch();
	await boot();
	await page.act(() =>
		notificationTap(base, { type: "roundtable:approval", approval: other.ref }),
	);
	await ready();
	expect(selected()).toBe(other.ref);
	expect(stored()).toBeNull();
	await unload();
	await boot();
	await ready();
	expect(dialog()).toBe(false);
});

test("a newer exact tap at the gate replaces the old locator on the next boot", async () => {
	launch();
	await boot(steps);
	await ready(steps);
	await page.act(() =>
		notificationTap(base, { type: "roundtable:approval", approval: other.ref }),
	);
	await says({ type: "gate", steps: [] });
	expect(dialog()).toBe(false);
	await unload();
	await boot();
	await ready();
	expect(selected()).toBe(other.ref);
	expect(stored()).toBeNull();
});

test("a tap while reconnecting never follows a new login or revives when the old login returns", async () => {
	await boot();
	await ready();
	await page.act(() => {
		store.dispatch({ type: "connection", status: "reconnecting" });
		notificationTap(base, { type: "roundtable:approval", approval: card.ref });
	});
	await ready([], crypto.randomUUID());
	await ready();
	expect(dialog()).toBe(false);
	expect(stored()).toBeNull();
});

test("explicit logout cancels the gated tap before the next login", async () => {
	launch();
	await boot(steps);
	await ready(steps);
	const submit = spyOn(HTMLFormElement.prototype, "submit").mockImplementation(
		() => {},
	);
	try {
		await page.render(<LogoutForm auth="password" />);
		await page.click(page.container.querySelector("button"));
		expect(submit).toHaveBeenCalledTimes(1);
		expect(stored()).toBeNull();
	} finally {
		submit.mockRestore();
	}
	await unload();
	await boot();
	await ready();
	expect(dialog()).toBe(false);
});

test("a denied socket discards the launch even before any ready", async () => {
	launch();
	await boot();
	await page.act(() => socket.onclose?.({ code: APP_CLOSE_FORBIDDEN }));
	expect(stored()).toBeNull();
	expect(dialog()).toBe(false);
});
