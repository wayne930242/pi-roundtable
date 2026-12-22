import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	type RoomView,
	type TaskDetailView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { loadKit } from "./lib/kit.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-10-12T01:00:00Z";
// No coordinator is listed: with one, the pages are kept and a swipe goes back (steady-swipe.test.tsx).
const guide: RoomView = {
	key: "app:agent.guide",
	kind: "agent",
	name: "guide",
	displayName: "The guide",
	home: true,
	readOnly: false,
	typing: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
};
const session = {
	taskId: "copy",
	agent: guide.name,
	conversationId: "first",
	assignmentVersion: 1,
	createdAt: at,
};
const task: TaskDetailView = {
	id: session.taskId,
	assignee: guide.name,
	title: "Copy for review",
	status: "open",
	description: "",
	handoff: "",
	progress: "",
	version: 1,
	assignmentVersion: 1,
	createdAt: at,
	updatedAt: at,
	sessions: [session],
	history: [],
};
const source = {
	room: "app:agent.writer",
	generation: "b".repeat(64),
	segment: 41,
	message: 42,
	current: true,
	kind: "agent",
	name: "writer",
	displayName: "Blue pencil",
	readOnly: false,
	helper: false,
	schedules: [],
	unread: 0,
	preview: "Earlier work",
	at,
};
let page: TestPage;
let restore: () => void;
const events = globalThis.EventSource;
const find = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const opened = '.switcher[data-state="open"]';
const ready = (principal: string) =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./pages/task-board.tsx"),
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
	Reflect.set(globalThis, "EventSource", events);
	await page.unmount();
	await releaseDom();
});
async function boot(width = 390) {
	viewport(width);
	window.history.replaceState(null, "", "/app/tasks/first");
	ready("owner");
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = String(input).split("?")[0];
		if (path === "api/config")
			return Response.json({
				title: "Workspace",
				timeZone: "UTC",
				mountPath: "/app",
				panes: ["rooms"],
				tier: "owner",
				app: {
					protocol: APP_PROTOCOL,
					surface: "app",
					home: "chats",
					openCoordinator: true,
					taskWorkspace: true,
				},
			});
		if (path === "api/rooms")
			return Response.json({
				rooms: [guide],
				hidden: [],
				pins: [],
				folders: [],
			});
		if (new Headers(init?.headers).get("x-task-principal") !== "owner")
			return Response.json({}, { status: 403 });
		switch (path) {
			case "api/tasks":
				return Response.json({ tasks: [task], rules: [guide], more: false });
			case "api/tasks/status":
				return Response.json({ cards: [] });
			case "api/tasks/copy":
				return Response.json(task);
			case "api/tasks/copy/sessions/first/history":
				return Response.json({
					session,
					messages: [
						{
							id: "1",
							turnId: "t",
							role: "assistant",
							text: "First page",
							at,
							files: [],
						},
					],
				});
			case "api/tasks/sources":
				return Response.json({ entries: [source], more: false });
			case `api/tasks/sources/${encodeURIComponent(source.room)}`:
				return Response.json({
					...source,
					messages: [
						{
							id: 42,
							room: source.room,
							kind: "agent",
							agent: source.name,
							author: source.displayName,
							at,
							text: source.preview,
							files: [],
						},
					],
					more: false,
					newer: false,
				});
			default:
				return Response.json({ entries: [], more: false });
		}
	}) as typeof fetch);
	restore = () => fetcher.mockRestore();
	await page.render(<App />);
	return shown(".task-content", "First page");
}
async function shown(selector: string, text = "") {
	const until = Date.now() + 1000;
	do {
		const node = [
			...page.container.querySelectorAll<HTMLElement>(selector),
		].find((node) => node.textContent.includes(text));
		if (node) return node;
		await page.act(() => Bun.sleep(10));
	} while (Date.now() < until);
	throw new Error(
		`Missing ${selector} ${text} at ${window.location.pathname}: ${page.container.textContent.slice(0, 260)}`,
	);
}
function swipe(node: HTMLElement, from = 5, to = 311, y = 380) {
	return page.act(() => {
		for (const [type, clientX, clientY] of [
			["pointerdown", from, 380],
			["pointermove", to, y],
			["pointerup", to, y],
		] as const)
			node.dispatchEvent(
				new PointerEvent(type, {
					pointerType: "touch",
					pointerId: 1,
					bubbles: true,
					clientX,
					clientY,
				}),
			);
	});
}
async function draft(text: string) {
	const field = (await shown("textarea")) as HTMLTextAreaElement;
	expect(field.value).toBe("");
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(field, text);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	expect(field.value).toBe(text);
}

test("a detail swipe opens work; Back and a left swipe close only the drawer", async () => {
	const content = await boot();
	await draft("Unsent");
	await swipe(content, 5, 12, 640);
	await swipe(await shown("textarea"));
	const selection = window.getSelection();
	selection?.selectAllChildren(await shown(".task-message"));
	expect(selection?.isCollapsed).toBe(false);
	await swipe(content);
	selection?.removeAllRanges();
	expect(find(opened)).toBeNull();
	await swipe(content);
	await shown(`${opened} .task-row[aria-current=true]`, task.title);
	expect(find(".switcher-list")).toBeNull();
	await page.act(() => window.history.back());
	await shown('.switcher[data-state="closed"]');
	await swipe(content);
	await swipe(await shown(`${opened} .task-index`), 280, 20);
	await shown('.switcher[data-state="closed"]');
	expect(window.location.pathname).toBe("/app/tasks/first");
	expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe(
		"Unsent",
	);
});

function touch(
	node: HTMLElement,
	type: string,
	clientX: number,
	pointerId = 1,
) {
	return page.act(() => {
		node.dispatchEvent(
			new PointerEvent(type, {
				pointerType: "touch",
				pointerId,
				bubbles: true,
				clientX,
				clientY: 380,
			}),
		);
	});
}

for (const interrupt of ["second finger", "pointercancel"]) {
	test(`${interrupt} aborts a drag without stranding the panel or changing history`, async () => {
		const content = await boot();
		await touch(content, "pointerdown", 5);
		await touch(content, "pointermove", 260);
		const panel = await shown(
			'.switcher[data-state="dragging"] .switcher-panel',
		);
		if (interrupt === "second finger") {
			await touch(panel, "pointerdown", 100, 2);
			await touch(panel, "pointerup", 100, 2);
			await touch(content, "pointerup", 260);
		} else await touch(content, "pointercancel", 260);
		expect(find(".switcher")?.dataset.state).toBe("closed");
		expect(
			find(".switcher")?.style.getPropertyValue("--switcher-progress"),
		).toBe("");
		expect(window.history.state?.rtSwitcher).toBeFalsy();
		await swipe(content);
		const index = await shown(`${opened} .task-index`);
		await touch(index, "pointerdown", 280);
		await touch(index, "pointermove", 20);
		await touch(index, "pointercancel", 20);
		expect(find(opened)).not.toBeNull();
		expect(window.history.state?.rtSwitcher).toBe(true);
		await page.act(() => window.history.back());
		await shown('.switcher[data-state="closed"]');
	});
}

test("task and earlier conversation drawers switch without duplicate visits or shared drafts", async () => {
	const content = await boot();
	await draft("Ledger draft");
	content.scrollTop = 126;
	await swipe(content);
	await page.click(await shown(`${opened} .task-row`, source.displayName));
	const earlier = await shown(".work-detail .task-content", source.preview);
	await draft("Earlier draft");
	earlier.scrollTop = 94;
	await swipe(earlier);
	await page.click(await shown(`${opened} .task-row`, task.title));
	expect((await shown(".task-content", "First page")).scrollTop).toBe(126);
	expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe(
		"Ledger draft",
	);
	await swipe(await shown(".task-content"));
	await page.click(await shown(`${opened} .task-row`, task.title));
	await shown('.switcher[data-state="closed"]');
	await page.act(() => window.history.back());
	expect(
		(await shown(".work-detail .task-content", source.preview)).scrollTop,
	).toBe(94);
	expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe(
		"Earlier draft",
	);
	await page.act(() => window.history.back());
	await shown(".task-content", "First page");
	expect(find(opened)).toBeNull();
});

test("the desktop index replaces the phone drawer and a new login cannot inherit it", async () => {
	const content = await boot(1023);
	await draft("Owner only");
	await swipe(content, 5, 600);
	await shown(`${opened} .task-row`);
	await page.act(() => viewport(1024));
	await shown(".task-workspace > .task-index");
	await page.act(() => Bun.sleep(20));
	expect(window.history.state?.rtSwitcher).toBeFalsy();
	await swipe(content, 5, 600);
	expect(find(opened)).toBeNull();
	await page.act(() => viewport(390));
	await swipe(content);
	await shown(`${opened} .task-row`);
	await page.act(() => ready("other"));
	await shown('[role="alert"]', "Task unavailable");
	expect(find(opened)).toBeNull();
	expect(find("textarea")).toBeNull();
});
