import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL_VERSION,
	type ConfigView,
	type RoomView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { api } from "./lib/api.ts";
import { store } from "./lib/app-store.ts";
import { loadKit } from "./lib/kit.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";

const guide: RoomView = {
	key: "chat:agent.guide",
	name: "guide",
	displayName: "Guide",
	kind: "agent",
	coordinator: true,
	home: true,
	readOnly: false,
	typing: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
};
const config: ConfigView = {
	title: "Chat",
	timeZone: "UTC",
	panes: ["rooms", "connectors"],
	connectorParts: { manage: true },
	app: { surface: "chat", protocol: "test", openCoordinator: true },
	mountPath: "/desk",
};
const id = "A1-b2_C3d4E5f6G7h8I9j0K1";
const card = (ms = 3_600_000) => ({
	id,
	name: "notes",
	source: "scout",
	expiresAt: new Date(Date.now() + ms).toISOString(),
});
const ready = (principal = "owner") =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 2, maxBytes: 500 },
	});
const select = (selector: string) =>
	document.querySelector<HTMLElement>(selector);
const link = () => select("[data-connector-request] a");
let page: TestPage;
let actions: unknown[];
let reads: { owner: string | null; reply(response: Response): void }[];
let restore: () => void;
const refresh = () => page.act(() => store.dispatch({ type: "changed" }));
const answer = (
	index: number,
	cards: ReturnType<typeof card>[],
	status = 200,
) =>
	page.act(() => {
		const read = reads[index];
		if (!read) throw new Error(`missing snapshot ${index}`);
		read.reply(Response.json({ cards }, { status }));
	});
const boot = async (settings = config, path = "/desk/") => {
	window.history.replaceState(null, "", path);
	const spy = spyOn(api, "config").mockResolvedValue(settings);
	await page.render(<App />);
	await page.act(() => Bun.sleep(35));
	spy.mockRestore();
};

beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./pages/room.tsx"),
		import("./pages/connectors.tsx"),
		import("./components/host-ui.tsx"),
	]);
	const account = document.createElement("link");
	account.id = "account-styles";
	document.head.append(account);
	Reflect.set(
		globalThis,
		"EventSource",
		class extends EventTarget {
			close() {}
		},
	);
	setConnection(
		partial<AppConnection>({
			focus: (room) => store.dispatch({ type: "focused", room }),
			send: (frame) => {
				actions.push(frame);
				return true;
			},
			say: (...args) => {
				actions.push(args);
			},
		}),
	);
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
});
beforeEach(() => {
	reads = [];
	actions = [];
	ready();
	const rooms = spyOn(api, "rooms").mockResolvedValue({
		rooms: [guide],
		pins: [],
		hidden: [],
		folders: [],
	});
	const commands = spyOn(api, "roomCommands").mockResolvedValue({
		commands: [],
	});
	const history = spyOn(api, "messages").mockResolvedValue({
		messages: [
			{
				id: 1,
				room: guide.key,
				kind: "agent",
				agent: "guide",
				author: "Guide",
				files: [],
				text: "https://web.example/desk/connectors?add=arbitrary",
				at: new Date().toISOString(),
			},
		],
		more: false,
		cards: [],
	});
	const fetcher = spyOn(globalThis, "fetch").mockImplementation(((
		url,
		init,
	) => {
		if (init?.method && init.method !== "GET") actions.push([url, init.method]);
		if (String(url) === "api/rooms/connector-requests")
			return new Promise<Response>((reply) =>
				reads.push({
					owner: new Headers(init?.headers).get("x-task-principal"),
					reply,
				}),
			);
		if (String(url) === "api/connectors/managed")
			return Promise.resolve(Response.json([]));
		if (String(url) === `api/connectors/requests/${id}`)
			return Promise.resolve(
				Response.json({ ...card(), description: "Private purpose" }),
			);
		return Promise.resolve(Response.json({}, { status: 404 }));
	}) as typeof fetch);
	restore = () => {
		rooms.mockRestore();
		history.mockRestore();
		commands.mockRestore();
		fetcher.mockRestore();
	};
});
afterEach(async () => {
	await page.render(null);
	restore();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});

test("only an authoritative request renders, once, and its action opens the original prefilled form without a write", async () => {
	await boot();
	expect(select("[data-primary] .composer")).not.toBeNull();
	expect(link()).toBeNull();
	await answer(0, [card()]);
	await refresh();
	await answer(1, [card()]);
	expect(
		document.querySelectorAll(
			"[data-primary] .room-content [data-connector-request]",
		),
	).toHaveLength(1);
	expect(link()?.getAttribute("href")).toBe(`/desk/connectors?add=${id}`);
	for (const text of ["notes", "scout", "Expires", "Open form"])
		expect(link()?.textContent).toContain(text);
	expect(store.getState().cardOrder).toEqual([]);
	await page.click(link());
	await page.act(() => Bun.sleep(40));
	expect(select("dialog[open]")?.textContent).toContain(
		"A knight asked to add",
	);
	expect(
		document.querySelector<HTMLInputElement>(
			'dialog[open] input[placeholder="notion"]',
		)?.value,
	).toBe("notes");
	expect(
		document.querySelector<HTMLInputElement>('dialog[open] input[type="url"]')
			?.value,
	).toBe("");
	expect(actions).toEqual([]);
});

for (const [locale, title, marker, hint, action] of [
	[
		"en-GB",
		"Connector · notes",
		"Single-use link",
		"Opens the form only.",
		"Open form",
	],
	[
		"zh-TW",
		"\u9023\u63a5\u5668 · notes",
		"\u55ae\u6b21\u9023\u7d50",
		"\u53ea\u958b\u555f\u8868\u55ae\u3002",
		"\u958b\u555f\u8868\u55ae",
	],
] as const) {
	test(`${locale}: connector context stays outside the single form action`, async () => {
		await boot({ ...config, locale, timeZone: "Asia/Taipei" });
		await answer(0, [card()]);
		const request = select("[data-connector-request]");
		expect(request?.querySelector("strong")?.textContent).toBe(title);
		expect(request?.textContent).toContain(marker);
		expect(request?.textContent).toContain(hint);
		expect(request?.querySelector("time")?.textContent).toContain(
			"Asia/Taipei",
		);
		expect(request?.querySelectorAll("a, button")).toHaveLength(1);
		expect(link()?.textContent).toContain(action);
		expect(link()?.querySelector("strong, time")).toBeNull();
		expect(link()?.querySelector("svg")).not.toBeNull();
	});
}

test("hash mounting, other-tab claim, out-of-order refresh, reconnect and account change", async () => {
	await boot({ ...config, mountPath: undefined });
	await answer(0, [card()]);
	expect(link()?.getAttribute("href")).toBe(`#/connectors?add=${id}`);
	await refresh();
	await refresh();
	await answer(2, []);
	await answer(1, [card()]);
	expect(link()).toBeNull();
	await page.act(() => ready());
	await answer(3, [card()]);
	expect(link()).not.toBeNull();
	await refresh();
	await page.act(() => ready("next/owner"));
	await answer(4, [card()]);
	expect(link()).toBeNull();
	expect(reads[5]?.owner).toBe("next%2Fowner");
	await answer(5, [card()]);
	await refresh();
	await answer(6, [], 403);
	expect(link()).toBeNull();
});

test("same-grant reads make progress under continuous refresh and never undo a newer answer", async () => {
	await boot();
	// Keep at least one later request outstanding for every reply, including removals and denials.
	let taken = -1;
	for (const index of [0, 1, 3, 2, 5, 4, 6, 8, 7]) {
		for (let next = reads.length; next <= index + 1; next++) await refresh();
		await answer(index, index % 2 ? [] : [card()], index === 5 ? 403 : 200);
		taken = Math.max(taken, index);
		expect(!!link()).toBe(taken % 2 === 0);
	}
});

test("host revocation hides the action before the recheck and rejects a delayed read", async () => {
	await boot();
	await answer(0, [card()]);
	expect(link()).not.toBeNull();
	await refresh();
	await page.act(() =>
		store.dispatch({ type: "changed", connectorSources: true }),
	);
	expect(link()?.textContent).toBeUndefined();
	await answer(1, [card()]);
	expect(link()?.textContent).toBeUndefined();
	await answer(2, []);
	expect(link()).toBeNull();
});

test("a thread names its parent without claiming it is the direct conversation", async () => {
	await boot();
	const thread = { ...card(), thread: true };
	await answer(0, [thread]);
	expect(link()?.textContent).toContain("From a thread in scout");
});

test("the action expires even when no new frame arrives", async () => {
	await boot();
	await answer(0, [card(150)]);
	expect(link()).not.toBeNull();
	await page.act(() => Bun.sleep(180));
	expect(link()).toBeNull();
});

test("a direct room or a console without management never reads the snapshot", async () => {
	await boot(config, `/desk/room/${encodeURIComponent(guide.key)}`);
	await page.render(null);
	await boot({ ...config, connectorParts: { grants: true } });
	expect(reads).toEqual([]);
});
