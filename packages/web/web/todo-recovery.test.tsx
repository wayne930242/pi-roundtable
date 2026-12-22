import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL_VERSION,
	type TaskDetailView,
	type TaskTodoView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { hrefFor, navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-12-01T00:30:00Z";
const session = {
	taskId: "book",
	conversationId: "first",
	agent: "scribe",
	assignmentVersion: 1,
	createdAt: at,
};
const task: TaskDetailView = {
	id: "book",
	title: "Manuscripts",
	status: "open",
	version: 4,
	assignmentVersion: 1,
	assignee: "scribe",
	createdAt: at,
	updatedAt: at,
	description: "",
	progress: "",
	handoff: "",
	history: [],
	sessions: [session],
};
const base: TaskTodoView = {
	id: "source",
	title: "Private sources",
	createdBy: null,
	createdAt: at,
	assignee: "scribe",
	version: 5,
	assignmentVersion: 2,
	progress: { status: "pending" },
	dependencies: [],
	unmetDependencies: 0,
	threadId: null,
	result: null,
	completedAt: null,
};
const other = { ...base, id: "units", title: "Table units" };
const done = {
	...base,
	result: "Seven checked",
	completedAt: at,
	completedBy: "scribe",
	sourceConversationId: "first",
	sourceNumber: 1,
	completionConversationId: null,
	completionNumber: null,
};
const root = "/api/tasks/book";
const campaign = `${root}/campaign-history/first`;
const board = `${root}/campaigns/first/todos`;
const item = `${board}/source`;
const completed = `${root}/completed-todos`;
const key = "todo:book:first:source";
const json = (value: unknown, status = 200) => Response.json(value, { status });
const reads: URL[] = [];
const posts: { path: string; body: Record<string, unknown> }[] = [];
let page: TestPage;
let restore: () => void;
let view: TaskDetailView;
let entry: TaskTodoView;
let closed: boolean;
let read: (
	path: string,
	query: URLSearchParams,
) => Response | Promise<Response> | undefined;
let send: (path: string) => Response | Promise<Response>;
const get = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const button = (name: string) =>
	[...page.container.querySelectorAll("button")].find(
		(el) =>
			el.getAttribute("aria-label") === name || el.textContent.trim() === name,
	);
const click = (name: string) => page.click(button(name) ?? null);
const change = () => page.act(() => tapFrame({ type: "changed" }));
const go = (route: string) => page.act(() => navigate("tasks", route));
const draft = () => page.container.querySelector("textarea")?.value;
async function type(text: string, selector = "textarea") {
	const el = get(selector);
	if (!el) throw new Error(`Missing ${selector}`);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set?.call(el, text);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	});
}
const ready = (principal: string) =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
const events = globalThis.EventSource;
beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./pages/task-board.tsx"),
		import("./pages/workspace.tsx"),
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
			send: () => true,
			focus: (room) => store.dispatch({ type: "focused", room }),
		}),
	);
});
afterEach(async () => {
	await page.render(null);
	restore();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
	Reflect.set(globalThis, "EventSource", events);
});
async function boot(route = key, legacy = false, width = 390) {
	viewport(width);
	ready("owner");
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(route)}`,
	);
	view = task;
	entry = base;
	closed = false;
	reads.length = posts.length = 0;
	read = () => undefined;
	send = (path) =>
		path.endsWith("/start") ? json({}, 500) : json({ stopped: true });
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname;
		if (path === "/api/config")
			return json({
				title: "Work",
				timeZone: "UTC",
				mountPath: "/app",
				panes: ["rooms", "workspace"],
				tier: "owner",
				app: {
					protocol: "test",
					surface: "app",
					home: "chats",
					taskWorkspace: true,
					openCoordinator: true,
				},
			});
		if (path === "/api/rooms")
			return json({
				rooms: [
					{
						key: "app:agent.guide",
						name: "guide",
						displayName: "Guide",
						kind: "agent",
						home: true,
						coordinator: true,
						readOnly: false,
						mode: { yolo: false, longRunning: false },
					},
				],
				hidden: [],
				pins: [],
				folders: [],
			});
		if (path === "/api/workspace") return json({ roots: [] });
		if (!path.startsWith("/api/tasks"))
			return json({ messages: [], more: false });
		if (
			new Headers(init?.headers).get("x-task-principal") !==
			store.getState().principal?.id
		)
			return json({}, 403);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			return send(path);
		}
		reads.push(url);
		const override = read(path, url.searchParams);
		if (override) return override;
		if (path === "/api/tasks")
			return json({
				tasks: [view],
				rules: [{ name: "scribe", displayName: "Scribe" }],
				more: false,
				campaigns: true,
				...(!legacy && { todos: true }),
			});
		if (path === root) return json(view);
		if (path === "/api/tasks/status") return json({ cards: [] });
		const row = {
			...session,
			number: 1,
			startedAt: at,
			title: view.title,
			preview: "",
			closed,
		};
		if (path === `${root}/campaign-history`)
			return json({ campaigns: [row], total: 1, matches: 1, more: false });
		if (path === campaign)
			return json({
				...row,
				total: 1,
				closing: closed
					? {
							...session,
							closedAt: at,
							result: "Finished",
							evidence: "Appendix",
							unfinished: [],
						}
					: null,
			});
		if (path === `${root}/sessions/first/history`)
			return json({ session, messages: [] });
		if (path === board)
			return json({ todos: [entry, other], total: 2, more: false });
		if (path === item) return json(entry);
		if (path === `${board}/units`) return json(other);
		if (path === `${completed}/units`)
			return json({ ...done, id: other.id, title: other.title });
		if (path.endsWith("/assignments"))
			return json({ assignments: [], more: false });
		if (path.endsWith("/discussion"))
			return json({ threadId: null, comments: [], more: false });
		if (path === completed)
			return json(
				url.searchParams.has("query")
					? { todos: [done], total: 1, more: false }
					: { todos: [done], total: 23, more: true, cursor: "more" },
			);
		return json({ entries: [], more: false });
	}) as typeof fetch);
	restore = () => mock.mockRestore();
	await page.render(<App />);
	await page.act(() => Bun.sleep(20));
}

for (const transition of [
	"item completed",
	"campaign closed",
	"task completed",
	"task reassigned",
]) {
	test(`${transition}: only Stop survives a read-only transition and uses the original request`, async () => {
		await boot();
		const pending = Promise.withResolvers<Response>();
		const running =
			transition === "item completed" || transition === "task reassigned";
		if (running)
			send = (path) =>
				path.endsWith("/start") ? pending.promise : json({ stopped: true });
		await click("Start work");
		const requestId = posts[0]?.body.requestId;
		expect(requestId).toBeString();
		if (transition === "item completed") entry = done;
		if (transition === "campaign closed") closed = true;
		if (transition === "task completed")
			view = { ...task, status: "completed", version: 5 };
		if (transition === "task reassigned")
			view = { ...task, assignmentVersion: 5, version: 5 };
		await change();
		expect(page.container.textContent).toContain("Read-only");
		expect(draft()).toBeUndefined();
		expect(button("Change assignee")).toBeUndefined();
		expect(button("Start work")).toBeUndefined();
		expect(button("Stop")?.disabled).toBe(false);
		await click("Stop");
		if (running)
			await page.act(() => pending.resolve(json({ status: "stopped" })));
		expect(posts).toHaveLength(2);
		expect(posts[1]).toEqual({ path: `${item}/stop`, body: { requestId } });
		expect(button("Stop")).toBeUndefined();
	});
}

for (const denied of [campaign, item, `${item}/discussion`]) {
	test(`refresh rechecks ${denied} before exposing the original Stop, never the draft`, async () => {
		await boot();
		await type("old draft");
		await click("Start work");
		const requestId = posts[0]?.body.requestId;
		read = (path) => (path === denied ? json({}, 404) : undefined);
		await change();
		expect(page.container.textContent).not.toContain(base.title);
		expect(draft()).toBeUndefined();
		expect(button("Stop")).toBeUndefined();
		const fresh = Promise.withResolvers<Response>();
		reads.length = 0;
		read = (path) =>
			path === `${item}/discussion` ? fresh.promise : undefined;
		entry = { ...base, title: "Newly authorized" };
		await click("Refresh to-dos");
		expect(reads.some((url) => url.pathname === denied)).toBe(true);
		expect(page.container.textContent).not.toContain(base.title);
		expect(button("Stop")).toBeUndefined();
		await page.act(() =>
			fresh.resolve(json({ threadId: null, comments: [], more: false })),
		);
		expect(page.container.textContent).toContain(entry.title);
		expect(draft()).toBe("");
		expect(button("Stop")?.disabled).toBe(false);
		await click("Stop");
		expect(posts).toHaveLength(2);
		expect(posts[1]).toEqual({ path: `${item}/stop`, body: { requestId } });
	});
}

test("a changed frame must reacquire the item and discussion after campaign denial without reopening the old sheet", async () => {
	await boot();
	await type("old draft");
	await click("Change assignee");
	expect(get("dialog .todo-sheet")).toBeTruthy();
	read = (path) => (path === campaign ? json({}, 404) : undefined);
	await change();
	expect(get("dialog .todo-sheet")).toBeNull();
	const delayed = Promise.withResolvers<Response>();
	read = (path) => (path === item ? delayed.promise : undefined);
	await change();
	expect(page.container.textContent).not.toContain(base.title);
	expect(button("Start work")).toBeUndefined();
	await page.act(() => delayed.resolve(json({ ...base, title: "Rechecked" })));
	expect(page.container.textContent).toContain("Rechecked");
	expect(get("dialog .todo-sheet")).toBeNull();
	expect(draft()).toBe("");
	expect(posts).toEqual([]);
});

test("a failed campaign recheck cannot discard a sibling's live stop or pass it to another owner", async () => {
	await boot();
	const pending = Promise.withResolvers<Response>();
	send = (path) =>
		path.endsWith("/start") ? pending.promise : json({ stopped: true });
	await click("Start work");
	const requestId = posts[0]?.body.requestId;
	await go("todo:book:first:units");
	expect(button("Stop")).toBeUndefined();
	read = (path) => (path === campaign ? json({}, 404) : undefined);
	await change();
	expect(page.container.textContent).not.toContain(other.title);
	read = () => undefined;
	await go(key);
	expect(page.container.textContent).toContain(base.title);
	expect(button("Stop")?.disabled).toBe(false);
	await click("Stop");
	expect(posts[1]).toEqual({ path: `${item}/stop`, body: { requestId } });
	await page.act(() => ready("second"));
	await page.act(() => pending.resolve(json({ status: "stopped" })));
	expect(button("Stop")).toBeUndefined();
	expect(posts).toHaveLength(2);
});

for (const route of [
	key,
	"standing-todo:book:units",
	"completed-todos:book:units",
]) {
	test(`a Files recheck of ${route} cannot revoke another stop or revive a denied draft`, async () => {
		await boot();
		const pending = Promise.withResolvers<Response>();
		send = (path) =>
			path.endsWith("/start") ? pending.promise : json({ stopped: true });
		await type("private draft");
		await click("Start work");
		const requestId = posts[0]?.body.requestId;
		if (route !== key) await go(route);
		const missing =
			route === key
				? item
				: route.startsWith("standing-")
					? `${root}/todos/units`
					: `${completed}/units`;
		read = (path) => (path === missing ? json({}, 404) : undefined);
		reads.length = 0;
		await page.act(() => navigate("workspace"));
		await page.act(() => Bun.sleep(20));
		const returned = get(".topbar .work-back")?.getAttribute("href");
		const probed = reads.some((url) => url.pathname === missing);
		read = () => undefined;
		await go(key);
		await click("Refresh to-dos");
		expect(button("Stop")?.disabled).toBe(false);
		expect(button("Start work")).toBeUndefined();
		expect(draft()).toBe(route === key ? "" : "private draft");
		expect(probed).toBe(!route.startsWith("standing-"));
		expect(returned).toBe(hrefFor("tasks"));
		await click("Stop");
		await page.act(() => pending.resolve(json({ status: "stopped" })));
		expect(posts).toHaveLength(2);
		expect(posts[1]).toEqual({ path: `${item}/stop`, body: { requestId } });
	});
}

for (const route of [
	key,
	"standing-todo:book:source",
	"completed-todos:book:source",
	"completed-todos:book",
]) {
	test(`Files never probes or links an unsupported typed route: ${route}`, async () => {
		await boot(route, true);
		expect(page.container.textContent).toContain("Task unavailable.");
		await page.act(() => navigate("workspace"));
		await page.act(() => Bun.sleep(20));
		expect(reads.filter((url) => url.pathname.includes("todos"))).toHaveLength(
			0,
		);
		expect(get(".topbar .work-back")?.getAttribute("href")).toBe(
			hrefFor("tasks"),
		);
		expect(posts).toHaveLength(0);
	});
}

test("the phone shows the unfinished-only hint below the pinned board, outside the scrolling messages", async () => {
	await boot("campaigns:book:first");
	const hint = get("[data-phone] .todo-pinned + small");
	expect(hint?.textContent).toContain(
		"Only unfinished to-dos, not updates or notifications.",
	);
	expect(hint && getComputedStyle(hint).display).not.toBe("none");
});

for (const route of ["task:book", "campaigns:book"]) {
	test(`only the selected task supplies a bounded, unfiltered completed count: ${route}`, async () => {
		await boot(route, false, 1440);
		expect(get(".page-tabs button:last-child")?.textContent.trim()).toBe(
			"Completed 23",
		);
		expect(
			reads
				.filter((url) => url.pathname.includes("todos"))
				.map((url) => url.search),
		).toEqual(["?limit=1"]);
		read = (path) =>
			path === completed
				? json({ todos: [], more: false, total: 0 })
				: undefined;
		await change();
		expect(get(".page-tabs button:last-child")?.textContent.trim()).toBe(
			"Completed 0",
		);
	});
}

test("the completed tab counts the whole task, even in a restored search, without item fetches", async () => {
	await boot("completed-todos:book", false, 1440);
	const tab = () => get('.page-tabs [aria-current="page"]')?.textContent.trim();
	expect(tab()).toBe("Completed 23");
	await type("Private", 'input[aria-label="Search completed to-dos"]');
	expect(page.container.textContent).toContain("1 to-do found");
	expect(tab()).toBe("Completed 23");
	await go("task:book");
	reads.length = 0;
	await go("completed-todos:book");
	expect(page.container.textContent).toContain("1 to-do found");
	expect(tab()).toBe("Completed 23");
	expect(
		reads.filter(
			(u) => u.pathname === completed && !u.searchParams.has("query"),
		),
		// The tab stayed, and its count with it.
	).toHaveLength(0);
	expect(reads.some((u) => u.pathname.startsWith(`${completed}/`))).toBe(false);
	read = (path, q) =>
		path === completed && !q.has("query") ? json({}, 404) : undefined;
	await change();
	expect(tab()).toBe("Completed");
	expect(posts).toHaveLength(0);
});
