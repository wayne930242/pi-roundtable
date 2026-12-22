import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	type ConfigView,
	type RoomView,
	type TaskDetailView,
	type TaskSessionView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { inReach, openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { clearDrafts } from "./lib/drafts.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { hrefFor, navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { deferEditorSelection, view, viewport } from "./workspace-fixture.tsx";

const guide: RoomView = {
	key: "app:agent.guide",
	kind: "agent",
	name: "guide",
	displayName: "The guide",
	coordinator: true,
	home: true,
	readOnly: false,
	typing: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
};
const { coordinator: _coordinator, ...other } = guide;
const writer: RoomView = {
	...other,
	key: "app:agent.writer",
	name: "writer",
	displayName: "Blue pen",
	home: false,
};
const at = "2026-10-12T01:00:00Z";
const first: TaskSessionView = {
	taskId: "copy",
	conversationId: "first /?#",
	agent: "writer",
	assignmentVersion: 2,
	createdAt: at,
};
const last = { ...first, conversationId: "last" };
const old = { ...first, conversationId: "history", assignmentVersion: 1 };
const task: TaskDetailView = {
	id: first.taskId,
	title: "Copy for review",
	description: "",
	handoff: "",
	progress: "",
	version: 5,
	status: "open",
	assignmentVersion: 2,
	assignee: "writer",
	createdAt: at,
	updatedAt: at,
	sessions: [old, first, last],
	history: [],
};
const file = "docs:folder/notes.txt";
const draft = "Unsent blue pencil";
let page: TestPage;
let restore: () => void;
let rooms: RoomView[];
let denied: boolean;
let nextPage: boolean;
const reads: string[] = [];
let book: TaskDetailView;
let pending: Promise<void> | undefined;
const find = (selector: string) => inReach(page.container, selector);
const ready = (principal = "owner") =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
beforeAll(async () => {
	page = await openPage();
	deferEditorSelection();
	await Promise.all([
		loadKit(),
		import("./pages/room.tsx"),
		import("./pages/task-board.tsx"),
		import("./components/room-menu.tsx"),
		import("./components/host-ui.tsx"),
	]);
	const account = document.createElement("link");
	account.id = "account-styles";
	document.head.append(account);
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
	clearDrafts();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
});

async function boot(path: string, hash = false, width = 390) {
	viewport(width);
	window.history.replaceState(null, "", (hash ? "/#/" : "/app/") + path);
	ready();
	rooms = [guide, writer];
	denied = false;
	nextPage = false;
	reads.length = 0;
	book = task;
	pending = undefined;
	const config: ConfigView = {
		title: "Workspace",
		timeZone: "UTC",
		panes: ["rooms", "workspace", "table"],
		tier: "owner",
		...(!hash && { mountPath: "/app" }),
		app: {
			protocol: APP_PROTOCOL,
			surface: "app",
			home: "chats",
			taskWorkspace: true,
			openCoordinator: true,
		},
	};
	const events = globalThis.EventSource;
	Reflect.set(
		globalThis,
		"EventSource",
		class extends EventTarget {
			close() {}
		},
	);
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = String(input);
		if (url === "api/config") return Response.json(config);
		if (url === "api/rooms")
			return Response.json({ rooms, hidden: [], pins: [], folders: [] });
		for (const room of rooms) {
			const base = `api/rooms/${encodeURIComponent(room.key)}`;
			if (url === `${base}/commands`) return Response.json({ commands: [] });
			if (url.startsWith(`${base}/messages?`))
				return Response.json({
					messages: [
						{
							id: 81,
							room: room.key,
							kind: "agent",
							agent: room.name,
							author: room.displayName,
							text: `Answer from ${room.name}`,
							at,
							files: [],
						},
					],
					more: false,
					cards: [],
				});
		}
		if (url === "api/workspace")
			return Response.json({
				roots: [{ id: "docs", label: "Documents", writable: true }],
			});
		if (url.startsWith("api/workspace/docs/list"))
			return Response.json({ path: "", entries: [], truncated: false });
		if (url.startsWith("api/workspace/docs/file"))
			return Response.json(
				view("folder/notes.txt", { text: "Hello", mtimeMs: 1 }),
			);
		if (url.startsWith("api/tasks")) {
			if (pending) await pending;
			if (
				denied ||
				new Headers(init?.headers).get("x-task-principal") !== "owner"
			)
				return Response.json({}, { status: 403 });
			if (url === "api/tasks/status") return Response.json({ cards: [] });
			reads.push(url);
			if (url === "api/tasks?previews=1")
				return Response.json({ tasks: [book], rules: [writer] });
			if (/^api\/tasks\?previews=1&limit=(25|100&status=open)/.test(url))
				return Response.json(
					nextPage && !url.includes("cursor=")
						? { tasks: [], rules: [writer], more: true, cursor: "next" }
						: { tasks: [book], rules: [writer], more: false },
				);
			if (url === "api/tasks/copy") return Response.json(book);
			for (const session of book.sessions) {
				if (
					url.startsWith(
						`api/tasks/copy/sessions/${encodeURIComponent(session.conversationId)}/history?`,
					)
				)
					return Response.json({
						session,
						messages: [
							{
								id: "1",
								turnId: "t",
								role: "assistant",
								text: `Page ${session.conversationId}`,
								at,
								files: [],
							},
						],
					});
			}
		}
		return Response.json({}, { status: 404 });
	}) as typeof fetch);
	restore = () => {
		fetcher.mockRestore();
		Reflect.set(globalThis, "EventSource", events);
	};
	await page.render(<App />);
}
async function shown(selector: string, text = "") {
	const until = Date.now() + 1500;
	do {
		const node = find(selector);
		if (node?.textContent.includes(text)) return node;
		await page.act(() => Bun.sleep(10));
	} while (Date.now() < until);
	throw new Error(
		`Missing ${selector} ${text} at ${window.location.href}: ${page.container.textContent.slice(0, 320)}`,
	);
}
async function writeDraft(selector = "textarea") {
	const field = await shown(selector);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(field, draft);
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	expect((field as HTMLTextAreaElement).value).toBe(draft);
}
const go = (pane: string, key?: string) => page.act(() => navigate(pane, key));
async function backTo(label: string, href: string) {
	const back = await shown(".topbar .back-link", label);
	expect(back.getAttribute("href")).toBe(href);
	const saved = JSON.stringify([window.history.state, window.location.href]);
	for (const secret of [draft, task.title, writer.displayName])
		expect(saved).not.toContain(secret);
	await page.click(back);
}

test("a direct file bookmark ignores foreign sources and returns to the coordinator", async () => {
	await boot(
		`workspace/${encodeURIComponent(file)}?from=https://example.invalid`,
	);
	await shown(".ws-file-title", "notes.txt");
	expect(find(".app")?.hasAttribute("data-bar")).toBe(true);
	await backTo(guide.displayName, "/app/");
	await shown("[data-primary] .room-head", guide.displayName);
});

test("a coordinator draft and reading position survive nested Files and another shared page", async () => {
	await boot("");
	await shown("[data-mid]");
	await writeDraft();
	(await shown(".room-scroll")).scrollTop = 123;
	await go("more");
	await page.click(await shown('.steady-more a[href="/app/workspace"]'));
	await page.click(await shown(".ws-page a"));
	await shown(".ws-head");
	await go("settings");
	await backTo("More", hrefFor("more"));
	await page.click(await shown('.steady-nav [data-root="conversation"]'));
	await shown("[data-primary] [data-mid]");
	expect((await shown(".room-scroll")).scrollTop).toBe(123);
	expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe(draft);
});

test("the selected task conversation keeps its draft and position on browser Back and in-page return", async () => {
	await boot(`tasks/${encodeURIComponent(first.conversationId)}`, false, 1280);
	await shown(".task-content", `Page ${first.conversationId}`);
	await writeDraft();
	(await shown(".task-content")).scrollTop = 213;
	await go("workspace");
	await shown(".ws-page");
	await page.act(() => window.history.back());
	await shown(".task-content", `Page ${first.conversationId}`);
	expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe(draft);
	expect((await shown(".task-content")).scrollTop).toBe(213);
	await go("workspace", file);
	await shown(".ws-file-title");
	await backTo(task.title, hrefFor("tasks", first.conversationId));
	await shown(".task-content", `Page ${first.conversationId}`);
	expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe(draft);
});

test("hash routing returns to the exact read-only history, not the latest assignment", async () => {
	await boot("tasks/history", true);
	await shown(".task-content", "Page history");
	(await shown(".task-content")).scrollTop = 142;
	await go("workspace");
	await shown(".ws-page");
	await go("workspace", file);
	await shown(".ws-file-title");
	await backTo(task.title, "#/tasks/history");
	await shown(".task-content", "Page history");
	expect((await shown(".task-content")).scrollTop).toBe(142);
	expect(!!find("textarea")).toBe(false);
});

test("return authorization uses the direct GET even if the task left the first page", async () => {
	await boot("tasks/history");
	await shown(".task-content", "Page history");
	reads.length = 0;
	nextPage = true;
	await go("workspace", file);
	await shown(".topbar .back-link", task.title);
	expect(reads).toEqual(["api/tasks/copy"]);
	await backTo(task.title, hrefFor("tasks", "history"));
	await shown(".task-content", "Page history");
	expect(!!find("textarea")).toBe(false);
});

test("a task-only link returns to the conversation that was actually open", async () => {
	await boot("tasks/task%3Acopy");
	await shown(".task-content", "Page last");
	await go("workspace");
	await shown(".ws-page");
	book = {
		...task,
		sessions: [...task.sessions, { ...last, conversationId: "newer" }],
	};
	await backTo(task.title, hrefFor("tasks", last.conversationId));
	await shown(".task-content", "Page last");
});

test("losing a listed room while in Files cannot reveal its retained view or draft on Back", async () => {
	await boot(`room/${encodeURIComponent(writer.key)}`);
	await shown("[data-mid]", "Answer from writer");
	await writeDraft();
	await go("workspace");
	await shown(".ws-page");
	rooms = [guide];
	await page.act(() => store.dispatch({ type: "rooms_loaded", rooms }));
	await page.act(() => window.history.back());
	await page.act(() => Bun.sleep(40));
	const room = await shown(".steady-pane[data-shown]");
	expect(room.textContent).not.toContain(writer.displayName);
	// Not in a page out of view either: only the ledger still names the task's knight.
	expect(page.container.textContent).not.toContain("Answer from writer");
	expect(page.container.innerHTML).not.toContain(draft);
	expect(!!room.querySelector("textarea")).toBe(false);
});

test("a room source keeps only its numeric message and survives a second trip to Files", async () => {
	await boot(
		`room/${encodeURIComponent(writer.key)}?message=81&to=https://example.invalid`,
	);
	await shown("[data-mid]", "Answer from writer");
	await writeDraft();
	(await shown(".room-scroll")).scrollTop = 93;
	await go("workspace");
	await shown(".ws-page");
	await go("tasks", "history");
	await shown(".task-content", "Page history");
	await go("workspace");
	await shown(".topbar .back-link", task.title);
	await page.act(() => window.history.go(-2));
	await backTo(writer.displayName, `${hrefFor("room", writer.key)}?message=81`);
	await shown("[data-mid]", "Answer from writer");
	expect((await shown(".room-scroll")).scrollTop).toBe(93);
	expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe(draft);
});

test("the same room key cannot inherit a different viewer's draft", async () => {
	await boot("");
	await shown("[data-mid]");
	await writeDraft();
	await go("workspace");
	await shown(".ws-page");
	await page.act(() => ready("another"));
	await go("");
	await shown("[data-mid]");
	expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe("");
});

test("old list and table bookmarks offer the task board", async () => {
	await boot("rooms");
	await shown(".chat-list");
	expect(
		(await shown(".topbar .back-link", "Task board")).getAttribute("href"),
	).toBe("/app/tasks");
	await go("table");
	await backTo("Task board", "/app/tasks");
	await shown(".task-index");
});

test("an unsaved file blocks both the return link and browser Back", async () => {
	await boot("tasks/last");
	await shown(".task-content", "Page last");
	await go("workspace", file);
	await shown(".ws-file-title");
	const { EditorView } = await import("@codemirror/view");
	const host = await shown(".ws-editor");
	for (let n = 0; n < 100 && !host.shadowRoot?.querySelector(".cm-editor"); n++)
		await page.act(() => Bun.sleep(10));
	const editor = EditorView.findFromDOM(
		host.shadowRoot?.querySelector(".cm-editor") ?? host,
	);
	if (!editor) throw new Error("No editor");
	await page.click(await shown(".ws-actions button", "Edit"));
	await page.act(() =>
		editor.dispatch({ changes: { from: 0, insert: "Edited " } }),
	);
	await shown(".ws-file-title", "•");
	const answer = async (name: string) => {
		const dialog = await shown("dialog[open]", "Unsaved changes, leave?");
		await page.click(
			[...dialog.querySelectorAll("button")].find(
				(button) => button.textContent === name,
			) ?? null,
		);
	};
	await backTo(task.title, hrefFor("tasks", last.conversationId));
	await answer("Keep editing");
	await page.act(() => Bun.sleep(300));
	expect(editor.state.doc.toString()).toBe("Edited Hello");
	await page.act(() => window.history.back());
	await answer("Discard");
	await shown(".task-content", "Page last");
});

test("a handoff sheet keeps unsaved text on same-owner reconnect but not on viewer switch", async () => {
	await boot("tasks/last");
	await shown(".task-content", "Page last");
	await page.click(await shown('[aria-label="Task actions"]'));
	const dialog = await shown("dialog[open]", "Assign rule");
	await page.click(
		[...dialog.querySelectorAll("button")].find(
			(button) => button.textContent === "Assign rule",
		) ?? null,
	);
	const selector = "dialog[open] textarea";
	await writeDraft(selector);
	await page.act(() => ready());
	expect((find(selector) as HTMLTextAreaElement | null)?.value).toBe(draft);
	await page.act(() => ready("another"));
	expect(!!find(selector)).toBe(false);
	expect(page.container.textContent).not.toContain(draft);
});

test("reconnect hides the old title until reauthorized; a later denial removes the target", async () => {
	await boot("tasks/last");
	await shown(".task-content", "Page last");
	await writeDraft();
	await go("workspace");
	await shown(".topbar .back-link", task.title);
	const delayed = Promise.withResolvers<void>();
	pending = delayed.promise;
	await page.act(() => ready());
	expect(page.container.textContent).not.toContain(task.title);
	denied = true;
	await page.act(() => delayed.resolve());
	await page.act(() => tapFrame({ type: "task_status_changed" }));
	await backTo(guide.displayName, hrefFor(""));
	await shown("[data-primary] .room-head");
	expect(page.container.textContent).not.toContain(task.title);
});
