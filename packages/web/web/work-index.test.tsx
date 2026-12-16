import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	type ConfigView,
	type RoomMessage,
	type RoomView,
	type TasksView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { loadKit } from "./lib/kit.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";

const chats = {
	surface: "app",
	protocol: APP_PROTOCOL,
	home: "chats",
} as const;
const config: ConfigView = {
	title: "Workspace",
	timeZone: "UTC",
	mountPath: "/app",
	panes: ["rooms", "workspace"],
	tier: "owner",
	app: { ...chats, openCoordinator: true, taskWorkspace: true },
};
const agent = (name: string, displayName: string): RoomView => ({
	key: `app:agent.${name}`,
	kind: "agent",
	name,
	displayName,
	home: false,
	readOnly: false,
	typing: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
});
const guide: RoomView = {
	...agent("guide", "The guide"),
	home: true,
	coordinator: true,
};
const scribe = agent("scribe", "Cobalt notebook");
const reply: RoomMessage = {
	id: 42,
	room: scribe.key,
	kind: "agent",
	agent: scribe.name,
	author: scribe.displayName,
	at: "2026-10-12T01:00:00Z",
	text: "The second draft is ready.",
	files: [],
};
const rooms = [guide, { ...scribe, last: reply }];
const book: TasksView = {
	tasks: [],
	rules: rooms.map(({ name, displayName }) => ({ name, displayName })),
};
const listing = "api/tasks?previews=1";
let page: TestPage;
let restore: () => void;
const taskReads: string[] = [];
const originalEvents = globalThis.EventSource;

beforeAll(async () => {
	page = await openPage();
	window.innerWidth = 390;
	const account = document.createElement("link");
	account.id = "account-styles";
	document.head.append(account);
	await Promise.all([
		loadKit(),
		import("./pages/room.tsx"),
		import("./pages/chats-home.tsx"),
		import("./pages/workspace.tsx"),
		import("./pages/task-board.tsx"),
		import("./components/host-ui.tsx"),
		import("./components/room-menu.tsx"),
	]);
	Reflect.set(
		globalThis,
		"EventSource",
		class extends EventTarget {
			close() {}
		},
	);
	setConnection(
		partial<AppConnection>({
			send: () => true,
			focus: (key) => store.dispatch({ type: "focused", room: key }),
		}),
	);
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
	Reflect.set(globalThis, "EventSource", originalEvents);
});
afterEach(async () => {
	await page.render(null);
	restore();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});

async function boot(path = "/app/", settings = config) {
	window.history.replaceState(null, "", path);
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: "owner",
		name: "Owner",
		uploads: { perMessage: 3, maxBytes: 1000 },
	});
	taskReads.length = 0;
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = String(input);
		if (path === "api/config") return Response.json(settings);
		if (path === "api/rooms")
			return Response.json({ rooms, hidden: [], folders: [], pins: [] });
		for (const room of rooms) {
			const base = `api/rooms/${encodeURIComponent(room.key)}`;
			if (path === `${base}/commands`) return Response.json({ commands: [] });
			if (path.startsWith(`${base}/messages?`))
				return Response.json({
					messages: room.last ? [room.last] : [],
					cards: [],
					more: false,
				});
		}
		if (path === "api/workspace")
			return Response.json({
				roots: [{ id: "drafts", label: "Draft files", writable: false }],
			});
		if (path.startsWith("api/tasks")) {
			taskReads.push(path);
			if (new Headers(init?.headers).get("x-task-principal") !== "owner")
				return Response.json({}, { status: 403 });
			if (path === listing) return Response.json(book);
			if (path === "api/tasks/status") return Response.json({ cards: [] });
		}
		return Response.json({}, { status: 404 });
	}) as typeof fetch);
	restore = () => fetcher.mockRestore();
	await page.render(<App />);
}

async function shown(selector: string) {
	const deadline = Date.now() + 1000;
	do {
		const node = page.container.querySelector<HTMLElement>(selector);
		if (node?.checkVisibility()) return node;
		await page.act(() => Bun.sleep(10));
	} while (Date.now() < deadline);
	throw new Error(`Missing ${selector} at ${window.location.pathname}`);
}

// Ignore the shell's other panes, closed menus and non-interactive copies of the name.
function choices(index: HTMLElement) {
	return [
		...index.querySelectorAll<HTMLElement>(
			'a[href], button, [role="link"], [role="button"]',
		),
	]
		.filter(
			(node) =>
				!node.closest(
					'[hidden], [inert], [aria-hidden="true"], dialog:not([open]), :disabled, [aria-disabled="true"]',
				) &&
				node.checkVisibility({
					visibilityProperty: true,
					opacityProperty: true,
				}),
		)
		.map((node) => node.innerText);
}

async function backFromFiles() {
	expect((await shown(".ws-page")).textContent).toContain("Draft files");
	expect(window.location.pathname).toBe("/app/workspace");
	await page.click(await shown(".topbar .back-link"));
}

async function coordinatorHome() {
	expect(window.location.pathname).toBe("/app/");
	expect((await shown("[data-primary] .room-head h1")).textContent).toBe(
		guide.displayName,
	);
	expect(store.getState().focus).toBe(guide.key);
}

test("without opt-in, Files still returns to the chat list and never reads tasks", async () => {
	await boot("/app/", { ...config, app: chats });
	await page.click(await shown('[aria-label="All features"]'));
	const menu = await shown("dialog[open] .feature-groups");
	const files = [...menu.querySelectorAll("button")].find(
		(item) => item.textContent.trim() === "Files",
	);
	await page.click(files ?? null);
	await backFromFiles();
	expect(window.location.pathname).toBe("/app/");
	expect(choices(await shown(".chat-list")).join("\n")).toContain(
		scribe.displayName,
	);
	expect(taskReads).toEqual([]);
});

test("the same owner can open the listed agent and read its stored reply", async () => {
	await boot("/app/rooms");
	const row = await shown(`.chat-list a[data-room="${scribe.key}"]`);
	expect(row.innerText).toContain(scribe.displayName);
	expect(row.innerText).toContain(reply.text);
	await page.click(row);
	expect((await shown(`[data-mid="${reply.id}"]`)).textContent).toContain(
		reply.text,
	);
	expect(store.getState().focus).toBe(scribe.key);
});

test("Files opened from the coordinator returns to that same home via its back link", async () => {
	await boot();
	await coordinatorHome();
	await page.click(await shown('[aria-label="Room menu"]'));
	await page.click(await shown('dialog[open] a[href="/app/workspace"]'));
	await backFromFiles();
	await coordinatorHome();
});

test("an empty task ledger still offers the owner's existing conversation in the board", async () => {
	await boot();
	await coordinatorHome();
	await page.click(await shown('.room-head a[href="/app/tasks"]'));
	const index = await shown(".task-index");
	expect(window.location.pathname).toBe("/app/tasks");
	expect(taskReads).toContain(listing);
	const state = store.getState();
	expect(state.order).toContain(scribe.key);
	expect(state.hidden).not.toContain(scribe.key);
	expect(state.rooms[scribe.key]?.view?.last).toEqual(reply);
	expect(choices(index).join("\n")).toContain(scribe.displayName);
});
