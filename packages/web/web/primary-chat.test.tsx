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
	type TaskStatusCardView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { inReach, openPage, releaseDom, type TestPage } from "./dom.ts";
import { api } from "./lib/api.ts";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { hrefFor, navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";

const room = (name: string, extra: Partial<RoomView> = {}): RoomView => ({
	key: `app:agent.${name}`,
	kind: "agent",
	name,
	displayName: name,
	home: false,
	readOnly: false,
	typing: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
	...extra,
});
const guide = room("guide", {
	coordinator: true,
	displayName: "Current guide",
});
const other = room("other", { home: true, displayName: "Current guide" });
const config: ConfigView = {
	title: "Workspace",
	mountPath: "/app",
	panes: ["rooms", "schedules"],
	timeZone: "UTC",
	app: {
		surface: "app",
		protocol: "test",
		openCoordinator: true,
		taskWorkspace: true,
	},
};
const at = (n: number) => new Date(Date.UTC(2026, 9, 3, 7, n)).toISOString();
const card = (extra: Partial<TaskStatusCardView> = {}): TaskStatusCardView => ({
	conversationId: "talk/1 ?#",
	taskId: "task",
	agent: "helper",
	assignmentVersion: 2,
	title: "Outline",
	detail: "Slide five",
	readOnly: false,
	revision: 1,
	placement: 1,
	placedAt: at(2),
	updatedAt: at(2),
	status: "running",
	...extra,
});
const second = card({
	conversationId: "talk2",
	title: "Translation",
	placedAt: at(4),
});
let page: TestPage;
let rooms: RoomView[];
let listing: typeof api.rooms;
let more = false;
let requests: Array<(cards: TaskStatusCardView[], status?: number) => void>;
let expectedOwners: (string | null)[];
let restore: () => void;
const ready = (principal = "owner") =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 3, maxBytes: 1000 },
	});
const changed = () => page.act(() => tapFrame({ type: "task_status_changed" }));
const answer = (index: number, cards: TaskStatusCardView[], status?: number) =>
	page.act(() => {
		const resolve = requests[index];
		if (!resolve) throw new Error(`missing status request ${index}`);
		resolve(cards, status);
	});
const find = (selector: string) =>
	document.querySelector<HTMLElement>(selector);
const order = () =>
	[
		...document.querySelectorAll<HTMLElement>(
			".messages > [data-mid], .messages > [data-task-conversation]",
		),
	].map((el) => el.dataset.mid ?? el.dataset.taskConversation);
const settle = () =>
	page.act(async () => {
		await Bun.sleep(30);
	});
const boot = async (path = "/app/", settings = config) => {
	window.history.replaceState(null, "", path);
	const spy = spyOn(api, "config").mockResolvedValue(settings);
	await page.render(<App />);
	await settle();
	spy.mockRestore();
};

beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./pages/room.tsx"),
		import("./pages/task-board.tsx"),
		import("./components/host-ui.tsx"),
		import("./components/room-menu.tsx"),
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
			send: () => true,
			focus: (key) => store.dispatch({ type: "focused", room: key }),
		}),
	);
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
});
beforeEach(() => {
	ready();
	rooms = [other, guide];
	requests = [];
	expectedOwners = [];
	more = false;
	listing = async () => ({ rooms, hidden: [], folders: [], pins: [] });
	const list = spyOn(api, "rooms").mockImplementation(() => listing());
	const history = spyOn(api, "messages").mockImplementation(
		async (room, before) => ({
			messages: (before ? [0] : [1, 3, 5]).map((id) => ({
				id,
				room,
				kind: "agent" as const,
				agent: "guide",
				author: "Guide",
				files: [],
				text: `Reply ${id}`,
				at: at(id),
			})),
			more: more && !before,
			cards: [],
		}),
	);
	const commands = spyOn(api, "roomCommands").mockResolvedValue({
		commands: [],
	});
	const get = spyOn(globalThis, "fetch").mockImplementation(((url, init) => {
		if (String(url) !== "api/tasks/status")
			return Promise.resolve(Response.json({}, { status: 404 }));
		expectedOwners.push(new Headers(init?.headers).get("x-task-principal"));
		return new Promise<Response>((resolve) =>
			requests.push((cards, status = 200) =>
				resolve(Response.json({ cards }, { status })),
			),
		);
	}) as typeof fetch);
	restore = () => {
		list.mockRestore();
		history.mockRestore();
		commands.mockRestore();
		get.mockRestore();
	};
});
afterEach(async () => {
	await page.render(null);
	restore();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});

test("the workspace room menu contains only contextual controls, not a duplicate board or global settings", async () => {
	await boot();
	expect(store.getState().focus).toBe(guide.key);
	expect(window.location.pathname).toBe("/app/");
	expect(!!find('.steady-pane[data-pane="tasks"]')).toBe(true);
	expect(!!find(".chat-list, .room-list, .rail, .tabbar, .topbar")).toBe(false);
	expect(find(".room-head h1")?.textContent).toBe("Current guide");
	expect(find(".room-head svg")).not.toBeNull();
	expect(find(".composer textarea")).not.toBeNull();
	expect(find('.room-head a[href="/app/tasks"]')).toBeNull();
	await page.click(find('[aria-label="Room menu"]'));
	await settle();
	expect(find("dialog[open]")?.textContent).toContain("Start over");
	expect(find('dialog a[href="/app/settings"]')).toBeNull();
	expect(find('dialog a[href="/app/schedules"]')).toBeNull();
	expect(hrefFor("rooms")).toBe("/app/rooms");
	expect(
		!!find('dialog a[href="/app/rooms"], dialog a[href="/app/table"]'),
	).toBe(false);
	expect(find("dialog[open]")?.textContent).not.toContain("Knight templates");
	expect(find("dialog[open]")?.textContent).not.toContain("New task");
	expect(find("dialog[open] details")).toBeNull();
});

test("the room's menu hangs from its button, not from a corner of the window", async () => {
	await boot();
	const button = find('[aria-label="Room menu"]');
	if (!button) throw new Error("no button");
	button.getBoundingClientRect = () =>
		new DOMRect(window.innerWidth - 60, 12, 44, 44);
	await page.click(button);
	await settle();
	const dialog = find("dialog[open]");
	expect(dialog?.className).toBe("sheet");
	expect(dialog?.dataset.hangs).toBe("");
	expect(dialog?.style.getPropertyValue("--hang-top")).toBe("64px");
	expect(dialog?.style.getPropertyValue("--hang-end")).toBe("16px");
});

test("a coordinator without a task workspace still links to the list", async () => {
	await boot("/app/", {
		...config,
		app: { surface: "app", protocol: "test", openCoordinator: true },
	});
	await page.click(find('[aria-label="Room menu"]'));
	await settle();
	await page.click(find('dialog a[href="/app/rooms"]'));
	expect(window.location.pathname).toBe("/app/rooms");
	expect(find(".room-head")).toBeNull();
	expect(requests).toEqual([]);
});

test("no opt-in, non-owner, missing coordinator, a stale room_viewed, or a group cannot become the primary room", async () => {
	await boot("/app/", { ...config, app: { surface: "app", protocol: "test" } });
	expect(hrefFor("rooms")).toBe("/app/");
	expect(find(".rail")).not.toBeNull();
	expect(find(".room-head")).toBeNull();
	await page.render(null);
	await boot("/app/", { ...config, tier: "member" });
	expect(find(".room-head")).toBeNull();
	await page.render(null);
	rooms = [other, room("group", { kind: "group", coordinator: true })];
	store.dispatch({ type: "rooms_loaded", rooms });
	store.dispatch({ type: "room_viewed", view: guide });
	await boot();
	expect(find(".room-head")).toBeNull();
	expect(find(".rail")).not.toBeNull();
	expect(requests).toHaveLength(0);
});

test("malformed deep links are not bare entries and a missing coordinator falls back to the chosen list, even with another pane first", async () => {
	await boot("/app/room/%");
	expect(Boolean(inReach(document, "[data-primary]"))).toBe(false);
	await page.render(null);
	rooms = [other];
	requests.length = 0;
	await boot("/app/", { ...config, panes: ["schedules", "rooms"] });
	expect(find(".room-list")).not.toBeNull();
	expect(requests).toHaveLength(0);
});

test("a deep link to the coordinator is its conversation; listing loss removes it", async () => {
	await boot(`/app/room/${encodeURIComponent(guide.key)}`);
	expect(find(".room-head")).not.toBeNull();
	expect(find(".entry-switch [aria-current]")).not.toBeNull();
	expect(find(".room-back")).toBeNull();
	const composer = find(".composer textarea");
	expect(requests).toHaveLength(1);
	await page.act(() => navigate(""));
	await settle();
	expect(find(".composer textarea") === composer).toBe(true);
	expect(requests).toHaveLength(1);
	await page.act(() =>
		store.dispatch({ type: "rooms_loaded", rooms: [other] }),
	);
	await answer(0, [card()]);
	expect(Boolean(find(".room-head, [data-task-conversation]"))).toBe(false);
});

test("the board and its owner-only invalidations require a workspace, with no requests behind the gate", async () => {
	await boot("/app/", {
		...config,
		app: {
			surface: "app",
			protocol: "test",
			openCoordinator: true,
			home: "chats",
		},
	});
	expect(find(".room-head")).not.toBeNull();
	expect(find('a[href="/app/tasks"]')).toBeNull();
	await changed();
	expect(requests).toHaveLength(0);
	await page.render(null);
	store.dispatch({
		type: "gate",
		steps: [
			{
				id: "setup",
				label: "Setup",
				required: true,
				open: { page: "profile" },
			},
		],
	});
	await boot();
	await changed();
	expect(find(".room-head")).toBeNull();
	expect(requests).toHaveLength(0);
});

test("task captions identify blank tasks and their exact conversation without exposing messages", async () => {
	await boot();
	await answer(0, [
		card({ title: "  ", agentDisplayName: "Scout", conversationNumber: 3 }),
		{ ...second, title: "", agentDisplayName: "Scout", conversationNumber: 1 },
	]);
	const row = find("[data-task-conversation]");
	expect(row?.querySelector("strong")?.textContent).toBe("Untitled task");
	expect(row?.textContent).toContain("Scout");
	expect(row?.textContent).toContain("Conversation 3");
	expect(row?.textContent).not.toContain("helper");
	expect(find('[data-task-conversation="talk2"]')?.textContent).toContain(
		"Conversation 1",
	);
	await changed();
	await answer(1, [card({ title: "", revision: 2 })]);
	expect(row?.textContent).toContain("Untitled task");
	expect(row?.textContent).toContain("helper");
	expect(row?.textContent).not.toContain("Conversation");
});

test("snapshots revise a single keyed card in place, move only its new placement, drop absent rows and never add chat notifications", async () => {
	await boot();
	expect(requests).toHaveLength(1);
	const id = card().conversationId;
	await answer(0, [second, card(), card()]);
	expect(order()).toEqual(["1", id, "3", "talk2", "5"]);
	const row = find("[data-task-conversation]");
	expect(row?.querySelector("a")?.getAttribute("href")).toBe(
		hrefFor("tasks", id),
	);
	expect(row?.textContent).toContain("Slide five");
	await changed();
	await answer(1, [
		card({
			revision: 2,
			status: "writing",
			placedAt: at(8),
			updatedAt: at(8),
			detail: "Slide six",
		}),
		card(),
		second,
	]);
	expect(order()).toEqual(["1", id, "3", "talk2", "5"]);
	expect(find("[data-task-conversation]")).toBe(row);
	expect(row?.textContent).toContain("Slide six");
	await changed();
	const moved = card({
		revision: 3,
		placement: 2,
		placedAt: at(9),
		status: "waiting",
		detail: "Question",
	});
	await answer(2, [second, moved]);
	expect(order()).toEqual(["1", "3", "talk2", "5", id]);
	expect(row?.textContent).toContain("Question");
	await changed();
	await answer(3, [card()]);
	expect(order()).toEqual(["1", "3", "5", id]);
	expect(row?.textContent).toContain("Question");
	await changed();
	await answer(4, []);
	expect(order()).toEqual(["1", "3", "5"]);
	expect(store.getState().cardOrder).toEqual([]);
	expect(store.getState().rooms[guide.key]?.messages).toHaveLength(3);
});

test("microsecond placements break millisecond ties even when ids sort in the opposite order", async () => {
	await boot();
	await answer(0, [
		card({ conversationId: "a", placement: 11 }),
		card({ conversationId: "z", placement: 10 }),
	]);
	expect(order()).toEqual(["1", "z", "a", "3", "5"]);
});

test("status requests name the owner of the ready frame, including after a new login", async () => {
	await boot();
	await answer(0, [card()]);
	await changed();
	await answer(1, [], 403);
	expect(find("[data-task-conversation]")).toBeNull();
	await page.act(() => ready("new/owner %"));
	expect(expectedOwners).toEqual(["owner", "owner", "new%2Fowner%20%25"]);
});

test("reconnect, newer replies, viewer changes and refused snapshots exclude late owner data", async () => {
	await boot();
	await page.act(() => ready());
	expect(requests).toHaveLength(2);
	await answer(1, [second]);
	await answer(0, [card()]);
	expect(order()).toEqual(["1", "3", "talk2", "5"]);
	await changed();
	await changed();
	await answer(3, []);
	await answer(2, [card()]);
	expect(order()).toEqual(["1", "3", "5"]);
	await changed();
	await answer(4, [second]);
	await changed();
	await page.act(() => ready("other-viewer"));
	expect(find("[data-task-conversation]")).toBeNull();
	await answer(5, [card()]);
	expect(find("[data-task-conversation]")).toBeNull();
	await answer(6, [second]);
	await changed();
	await changed();
	await answer(8, [], 403);
	await answer(7, [card()]);
	expect(Boolean(find("[data-task-conversation]"))).toBe(false);
});

test("a mounted direct room keeps accepting progress for the new viewer without keeping the old viewer's data", async () => {
	await boot(`/app/room/${encodeURIComponent(guide.key)}`, {
		...config,
		app: { surface: "app", protocol: "test" },
	});
	const progress = (delta: string) =>
		page.act(() =>
			store.dispatch({
				type: "progress",
				room: guide.key,
				event: { type: "text", delta },
			}),
		);
	await progress("old");
	expect(store.getState().rooms[guide.key]?.progress.text).toBe("old");
	await page.act(() => ready("other-viewer"));
	expect(store.getState().order).toContain(guide.key);
	await progress("current");
	expect(store.getState().rooms[guide.key]?.progress.text).toBe("current");
	expect(store.getState().focus).toBe(guide.key);
	expect(requests).toHaveLength(0);
});

test("a viewer change hides the previous coordinator, history and task loader while the next list is pending or refused", async () => {
	await boot();
	await answer(0, [card()]);
	const next = Promise.withResolvers<Awaited<ReturnType<typeof api.rooms>>>();
	listing = () => next.promise;
	await page.act(() => ready("next"));
	expect(Boolean(find("[data-primary]"))).toBe(false);
	expect(store.getState().rooms[guide.key]).toBeUndefined();
	expect(store.getState().focus).toBeUndefined();
	await changed();
	expect(requests).toHaveLength(1);
	await page.act(() => next.reject(new Error("refused")));
	expect(Boolean(find("[data-primary]"))).toBe(false);
	expect(document.body.textContent).not.toContain("Reply 1");
});

test("a late recheck from a departed deep link cannot restore a removed coordinator on Back", async () => {
	rooms = [other];
	await boot();
	const stale = Promise.withResolvers<Awaited<ReturnType<typeof api.rooms>>>();
	let read = false;
	listing = () => {
		read = true;
		return stale.promise;
	};
	await page.act(() => navigate("room", "app:agent.missing"));
	await settle();
	expect(read).toBe(true);
	await page.act(() => navigate(""));
	await page.act(() =>
		stale.resolve({ rooms: [guide], pins: [], hidden: [], folders: [] }),
	);
	expect(store.getState().order).toEqual([other.key]);
	expect(requests).toHaveLength(0);
});

test("a temporary failure retries on the same socket, keeping existing cards until an authoritative reply", async () => {
	await boot();
	await answer(0, [], 503);
	await page.act(() => Bun.sleep(1100));
	expect(requests).toHaveLength(2);
	await answer(1, [card()]);
	await changed();
	await answer(2, [], 503);
	expect(find(".task-detail")?.textContent).toContain("Slide five");
	await page.act(() => Bun.sleep(1100));
	await answer(3, [card({ revision: 2, status: "done" })]);
	expect(find(".task-detail")?.textContent).toContain("Completed");
	await changed();
	await answer(4, [], 503);
	await page.render(null);
	await Bun.sleep(1100);
	expect(requests).toHaveLength(5);
});

test("a reader at the end still sees the moved card when native anchoring moves up without resizing the list", async () => {
	await boot();
	await answer(0, [card()]);
	const scroller = find(".room-scroll");
	if (!scroller) throw new Error("missing chat");
	Object.defineProperties(scroller, {
		clientHeight: { value: 500 },
		scrollHeight: { value: 2000 },
	});
	scroller.scrollTo = (options) => {
		if (typeof options === "object")
			scroller.scrollTop = Math.min(options.top ?? 0, 1500);
	};
	scroller.scrollTop = 1500;
	await changed();
	// The browser kept the first visible message fixed instead of the bottom.
	scroller.scrollTop = 1424;
	await answer(1, [card({ revision: 2, placement: 2, placedAt: at(8) })]);
	expect(scroller.scrollTop).toBe(1500);
	expect(find(".to-end")).toBeNull();
});

test("moving a card from above the reading row to below it at equal log height preserves that row and offers a jump", async () => {
	await boot();
	await answer(0, [card()]);
	const scroller = find(".room-scroll");
	const reading = find('[data-mid="3"]');
	if (!scroller || !reading) throw new Error("missing chat");
	Object.defineProperties(scroller, {
		clientHeight: { value: 500 },
		scrollHeight: { value: 2000 },
	});
	scroller.scrollTo = (options) => {
		if (typeof options === "object")
			scroller.scrollTop = Math.min(options.top ?? 0, 1500);
	};
	const rowTop = () => 900 + (order()[1] === "3" ? 0 : 76) - scroller.scrollTop;
	const y = () => rowTop() + (reading.querySelector(".message-meta") ? 20 : 0);
	const bubble = reading.querySelector(".bubble");
	if (!bubble) throw new Error("missing text");
	reading.getBoundingClientRect = () => new DOMRect(0, rowTop(), 300, 50);
	bubble.getBoundingClientRect = () => new DOMRect(0, y(), 300, 30);
	const scroll = (top: number) =>
		page.act(() => {
			scroller.scrollTop = top;
			scroller.dispatchEvent(new Event("scroll"));
		});
	await scroll(1500);
	await scroll(960);
	expect(y()).toBe(36);
	await page.act(() => ready());
	expect(find(".room-scroll") === scroller).toBe(true);
	expect(y()).toBe(36);
	await answer(1, [card({ revision: 2, placement: 2, placedAt: at(8) })]);
	expect(y()).toBe(36);
	expect(find(".to-end")?.textContent).toContain("Jump to latest progress");
	await page.click(find(".to-end"));
	expect(scroller.scrollTop).toBe(1500);
	expect(find(".to-end")).toBeNull();
});

test("prepending an older message keeps the first bubble fixed when its author header disappears", async () => {
	more = true;
	await boot();
	const scroller = find(".room-scroll");
	const row = find('[data-mid="1"]');
	const bubble = row?.querySelector(".bubble");
	if (!scroller || !row || !bubble) throw new Error("missing text");
	Object.defineProperties(scroller, {
		clientHeight: { value: 500 },
		scrollHeight: { value: 2000 },
	});
	const top = () => (find('[data-mid="0"]') ? 92 : 20) - scroller.scrollTop;
	const text = () => top() + (row.querySelector(".message-meta") ? 20 : 0);
	row.getBoundingClientRect = () => new DOMRect(0, top(), 320, 60);
	bubble.getBoundingClientRect = () => new DOMRect(0, text(), 320, 40);
	await page.act(() => {
		scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
	});
	expect(text()).toBe(40);
	await page.click(find(".older"));
	expect(order()[0]).toBe("0");
	expect(text()).toBe(40);
});
