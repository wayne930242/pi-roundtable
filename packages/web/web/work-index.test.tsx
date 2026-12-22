import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	type ConfigView,
	type RoomMessage,
	type RoomView,
	type TasksView,
	type WorkSourceEntry,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { inReach, openPage, releaseDom, type TestPage } from "./dom.ts";
import { fastNavCases } from "./fast-navigation.cases.ts";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { workDrawerCases } from "./work-drawer.cases.ts";
import { workCases } from "./work-index.cases.ts";
import { workIndexRefreshCases } from "./work-index-refresh.cases.ts";
import { viewport } from "./workspace-fixture.tsx";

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
/** A shell of one page at a time, whose task board lists its rows a page at a time too. */
const paged: ConfigView = {
	...config,
	app: {
		...chats,
		openCoordinator: true,
		taskWorkspace: true,
		legacyNavigation: true,
	},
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
	// Yesterday: the column lists the conversations of the last month.
	at: new Date(Date.now() - 86_400_000).toISOString(),
	text: "The second draft is ready.",
	files: [],
};
const rooms = [guide, { ...scribe, last: reply }];
/** What the next boot lists. */
let listed = rooms;
const book: TasksView = {
	tasks: [],
	rules: rooms.map(({ name, displayName }) => ({ name, displayName })),
};
const listing = /^api\/tasks\?previews=1&limit=(25|100&status=open)/;
const source: WorkSourceEntry = {
	room: scribe.key,
	generation: "b".repeat(64),
	segment: 41,
	message: 42,
	current: true,
	kind: "agent",
	name: scribe.name,
	displayName: scribe.displayName,
	readOnly: false,
	helper: false,
	schedules: [],
	unread: 1,
	preview: reply.text,
	at: reply.at,
};
const empty = { entries: [], more: false };
const base = `api/tasks/sources/${encodeURIComponent(scribe.key)}`;
const posts: { path: string; body: unknown }[] = [];
let custom: (
	path: string,
	query: URLSearchParams,
	post: boolean,
	signal?: AbortSignal | null,
) => Response | Promise<Response> | undefined;
const json = (value: unknown, status = 200) => Response.json(value, { status });
const find = (selector: string) => inReach(page.container, selector);
let page: TestPage;
let restore: () => void;
const taskReads: string[] = [];
const originalEvents = globalThis.EventSource;

beforeAll(async () => {
	page = await openPage();
	const account = document.createElement("link");
	account.id = "account-styles";
	document.head.append(account);
	await Promise.all([
		loadKit(),
		import("./pages/room.tsx"),
		import("./pages/host-room.tsx"),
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
	listed = rooms;
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});

async function boot(
	path = "/app/",
	settings = config,
	width = 390,
	handler: typeof custom = () => undefined,
) {
	viewport(width);
	custom = handler;
	posts.length = 0;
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
			return Response.json({
				rooms: listed,
				hidden: [],
				folders: [],
				pins: [],
			});
		for (const { view } of Object.values(store.getState().rooms)) {
			const base = `api/rooms/${encodeURIComponent(view?.key ?? "")}`;
			if (path === `${base}/commands`) return Response.json({ commands: [] });
			if (path.startsWith(`${base}/messages?`))
				return Response.json({
					messages: view?.last ? [view.last] : [],
					cards: [],
					more: false,
				});
		}
		if (path === "api/workspace")
			return Response.json({
				roots: [{ id: "drafts", label: "Draft files", writable: false }],
			});
		if (path === "api/host/inbox/one")
			return json({
				room: "app:inbox.one",
				kind: "inbox",
				id: "one",
				header: { title: "Inbox item", fields: [], actions: [] },
				access: { send: [], act: false },
				messages: [],
				more: false,
				cards: [],
				reads: [],
			});
		if (
			path.startsWith("api/tasks") ||
			path.startsWith("api/archive/history")
		) {
			taskReads.push(path);
			if (new Headers(init?.headers).get("x-task-principal") !== "owner")
				return Response.json({}, { status: 403 });
			const post = init?.method === "POST";
			if (post) posts.push({ path, body: JSON.parse(String(init.body)) });
			const url = new URL(path, "http://localhost/");
			const query = url.searchParams;
			const result = custom(url.pathname.slice(1), query, post, init?.signal);
			if (result) return result;
			if (path === "api/tasks?previews=1") return json(book);
			if (listing.test(path)) return json({ ...book, more: false });
			if (path.startsWith("api/tasks/sources?"))
				return json({
					entries: query.has("query") ? [] : [source],
					more: false,
				});
			if (
				path.startsWith("api/tasks/receivers?") ||
				path.startsWith("api/archive/history?")
			)
				return json(empty);
			if (
				path.startsWith(`${base}?`) &&
				query.get("generation") === source.generation &&
				query.get("segment") === "41"
			)
				return json({
					...source,
					messages: [reply],
					more: false,
					newer: false,
				});
			if (path === "api/tasks/status") return Response.json({ cards: [] });
		}
		return Response.json({}, { status: 404 });
	}) as typeof fetch);
	restore = () => fetcher.mockRestore();
	await page.render(<App />);
}

/** A room of a workspace that lists no coordinator: there the pages are not kept, and the work opens as a drawer. */
function bootRoom(
	width = 390,
	handler?: typeof custom,
	room = scribe.key,
	settings = config,
) {
	listed = [{ ...guide, coordinator: undefined }, ...rooms.slice(1)];
	return boot(
		`/app/room/${encodeURIComponent(room)}`,
		settings,
		width,
		handler,
	);
}

async function shown(selector: string) {
	const deadline = Date.now() + 1000;
	do {
		const node = find(selector);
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
	await page.act(() => navigate("workspace"));
	await backFromFiles();
	await coordinatorHome();
});

test("an empty task ledger still offers the owner's existing conversation in the board", async () => {
	await boot();
	await coordinatorHome();
	await page.click(await shown('.steady-nav [data-root="tasks"]'));
	await shown(".task-index .task-row");
	const index = await shown(".task-index");
	expect(window.location.pathname).toBe("/app/tasks");
	expect(taskReads.some((path) => listing.test(path))).toBe(true);
	const state = store.getState();
	expect(state.order).toContain(scribe.key);
	expect(state.hidden).not.toContain(scribe.key);
	expect(state.rooms[scribe.key]?.view?.last).toEqual(reply);
	expect(choices(index).join("\n")).toContain(scribe.displayName);
});

async function type(selector: string, text: string) {
	const input = await shown(selector);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(input),
			"value",
		)?.set?.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
const changed = () => page.act(() => tapFrame({ type: "changed" }));
const ready = (principal: string) =>
	page.act(() =>
		store.dispatch({
			type: "ready",
			principal,
			name: principal,
			protocol: APP_PROTOCOL_VERSION,
			uploads: { perMessage: 3, maxBytes: 1000 },
		}),
	);
async function clickText(selector: string, text: string) {
	const root = await shown(selector);
	await page.click(
		[...root.querySelectorAll("button")].find((button) =>
			button.textContent.includes(text),
		) ?? null,
	);
}
/** A knight's conversation as the kept page draws it, and as the page of another shell does. */
export const TALK = ".task-detail .room-scroll, .task-content";
export const ROW = ".task-detail .message, .work-message";
export const BOX = ".task-detail .composer textarea, .task-composer textarea";
export const SEND = ".task-detail .composer button, .task-composer button";
const openSource = async () => {
	await shown(".task-index .task-row");
	await clickText(".task-index", scribe.displayName);
	await shown(".task-detail [data-mid='42']");
};

const fixture = () => ({
	base,
	agent: scribe,
	boot,
	bootRoom,
	changed,
	choices,
	empty,
	clickText,
	config,
	find,
	json,
	openSource,
	page,
	paged,
	posts,
	ready,
	reply,
	shown,
	source,
	taskReads,
	type,
});
export type WorkFixture = ReturnType<typeof fixture>;
fastNavCases(fixture);
workCases(fixture);
workIndexRefreshCases(fixture);
workDrawerCases(fixture);

test("a search pins every page and an obsolete query cannot repaint any result", async () => {
	const late = Promise.withResolvers<Response>();
	await boot("/app/tasks", paged, 390, (path, q) => {
		if (path !== "api/tasks/sources") return;
		if (q.get("query") === "old") return late.promise;
		if (q.get("query") === "a&b")
			return q.get("cursor") === "+&#"
				? json({
						entries: [
							{
								...source,
								segment: 4,
								message: 5,
								current: false,
								readOnly: true,
								preview: "Second match",
							},
						],
						more: false,
					})
				: json({ entries: [source], more: true, cursor: "+&#" });
	});
	await type(".task-index input", "old");
	await type(".task-index input", "a&b");
	await clickText(".task-index", "Load more");
	expect(find(".task-index")?.textContent).toContain("Second match");
	await page.act(() =>
		late.resolve(
			json({
				entries: [{ ...source, displayName: "Late private hit" }],
				more: false,
			}),
		),
	);
	expect(page.container.textContent).not.toContain("Late private hit");
	await clickText(".task-index", "Include completed and archived");
	expect(
		taskReads.some(
			(url) =>
				url.startsWith("api/archive/history?") && url.includes("query=a%26b"),
		),
	).toBe(true);
	expect(find(".task-index")?.textContent).not.toContain("Second match");
	await ready("other/owner");
	expect(page.container.textContent).not.toContain(reply.text);
	expect(page.container.textContent).not.toContain(scribe.displayName);
	expect(posts).toEqual([]);
});

test("a refused resume is read again, not replayed, and a now historical segment cannot deliver to the new one", async () => {
	const result = Promise.withResolvers<Response>();
	let current = true;
	await boot("/app/tasks", config, 390, (path, _, post) => {
		if (post) return result.promise;
		if (path === base && !current)
			return json({
				...source,
				current: false,
				readOnly: true,
				messages: [
					reply,
					{
						...reply,
						id: 43,
						kind: "owner",
						text: "Still there?",
						delivery: "cancelled",
					},
				],
				more: false,
				newer: false,
			});
	});
	await openSource();
	await type(BOX, "Still there?");
	const send = await shown(SEND);
	await page.click(send);
	await page.click(send);
	expect(posts).toEqual([
		{
			path: `${base}/resume`,
			body: {
				generation: source.generation,
				segment: 41,
				text: "Still there?",
			},
		},
	]);
	current = false;
	await page.act(() => result.resolve(json({}, 404)));
	expect((await shown('[data-mid="43"]')).textContent).toContain("Cancelled");
	expect(page.container.textContent).toContain("Read-only");
	expect(!!find(BOX)).toBe(false);
	await changed();
	expect(posts).toHaveLength(1);
});

test("Files returns to the exact segment with its draft; a denied read removes it", async () => {
	let denied = false;
	await boot("/app/tasks", config, 390, (path) =>
		denied && path.startsWith("api/tasks/sources") ? json({}, 404) : undefined,
	);
	await openSource();
	const href = window.location.pathname;
	await type(BOX, "Draft only here");
	(await shown(TALK)).scrollTop = 155;
	await page.act(() => navigate("workspace"));
	await shown(".ws-page");
	const back = await shown(".work-back");
	expect(back.getAttribute("href")).toBe(href);
	expect(JSON.stringify(window.history.state)).not.toContain("Draft only here");
	await page.click(back);
	expect(((await shown(BOX)) as HTMLTextAreaElement).value).toBe(
		"Draft only here",
	);
	expect((await shown(TALK)).scrollTop).toBe(155);
	denied = true;
	await changed();
	expect(page.container.textContent).not.toContain(reply.text);
	expect(page.container.querySelectorAll(BOX)).toHaveLength(0);
	denied = false;
	await page.act(() => navigate("tasks"));
	await openSource();
	expect((find(BOX) as HTMLTextAreaElement).value).toBe("");
});

test("archive hits and dismissed children retain the exact parent, not a newer namesake", async () => {
	const old = { room: scribe.key, generation: "f".repeat(64), segment: 4 };
	const entry = {
		...old,
		name: "scribe",
		displayName: "Archived notebook",
		message: 6,
		at: reply.at,
		helper: false,
		preview: "Older ink",
		readOnly: true,
	};
	const child = {
		...source,
		room: "app:thread.folio",
		kind: "thread",
		name: "folio",
		displayName: "Dismissed thread",
		parent: old,
		dismissed: true,
		readOnly: true,
	};
	await boot("/app/tasks", paged, 1440, (path, q) => {
		if (path === "api/archive/history")
			return json({ entries: [entry], more: false });
		if (path === "api/tasks/sources")
			return json({ entries: [source, child], more: false });
		if (
			path === `api/archive/history/${encodeURIComponent(old.room)}` &&
			q.get("generation") === old.generation &&
			q.get("segment") === "4"
		)
			return json({
				...old,
				readOnly: true,
				messages: [{ ...reply, id: 6, text: "Archived ink", expiredFiles: 1 }],
				more: true,
				newer: false,
			});
	});
	await type(".task-index input", "ink");
	await clickText(".task-index", "Include completed and archived");
	const root = await shown(".task-index");
	expect(root.textContent).toContain("Archived notebook");
	expect(root.textContent).not.toContain("Dismissed thread");
	await clickText(".task-index", "Earlier records");
	expect(root.textContent).toContain("Dismissed thread");
	await clickText(".task-index", "Archived notebook");
	expect((await shown(".task-content")).textContent).toContain("Archived ink");
	expect(find(".task-content")?.textContent).toContain("1 file was removed");
	expect(page.container.querySelectorAll(BOX)).toHaveLength(0);
	expect(posts).toEqual([]);
});

test("only a live destination shows all schedules; a receiver with no history stays read-only", async () => {
	const schedules = ["Weekly report", "Monthly report"].map((title, index) => ({
		id: index + 1,
		title,
		recurrence: {},
		nextRun: reply.at,
	}));
	await boot("/app/tasks", config, 390, (path) => {
		if (path === "api/tasks/receivers")
			return json({
				entries: [
					{
						room: "app:group.inbox",
						kind: "group",
						generation: source.generation,
						name: "inbox",
						displayName: "Waiting inbox",
						helper: false,
						readOnly: true,
						schedules,
					},
				],
				more: false,
			});
		if (path === "api/tasks/sources")
			return json({ entries: [{ ...source, schedules }], more: false });
		if (path === base)
			return json({
				...source,
				schedules,
				messages: [reply],
				more: false,
				newer: false,
			});
	});
	expect((await shown(".task-index")).textContent).toContain("Waiting inbox");
	await openSource();
	const details = await shown(".work-schedules");
	expect(details.textContent).toContain("Weekly report");
	expect(details.textContent).toContain("Monthly report");
	expect(posts).toEqual([]);
});
