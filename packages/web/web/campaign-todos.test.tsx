import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL_VERSION,
	type TaskDetailView,
	type TaskTodoView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { inReach, openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { clearDrafts, draftOf, keepDraft } from "./lib/drafts.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-12-01T00:30:00Z";
const session = (conversationId: string) => ({
	conversationId,
	taskId: "book",
	assignmentVersion: 1,
	createdAt: at,
	agent: "scribe",
});
const first = session("first"),
	later = session("later");
const task: TaskDetailView = {
	id: "book",
	title: "Manuscripts",
	status: "open",
	version: 4,
	assignmentVersion: 1,
	assignee: "scribe",
	createdAt: at,
	updatedAt: at,
	description: "Private brief",
	progress: "",
	handoff: "",
	history: [],
	sessions: [first, later],
};
const rules = [
	{ name: "scribe", displayName: "Scribe" },
	{ name: "knight", displayName: "Gawain" },
];
const coordinator = "app:agent.guide";
const root = "api/tasks/book";
const board = `${root}/campaigns/first/todos`,
	standing = `${root}/todos`,
	completed = `${root}/completed-todos`;
const item = `${board}/source`;
const current = "campaigns:book:first";
const base: TaskTodoView = {
	id: "source",
	title: "Check sources",
	createdBy: null,
	createdAt: at,
	assignee: "scribe",
	version: 5,
	assignmentVersion: 2,
	progress: { status: "waiting", who: "Editor", what: "raw data" },
	dependencies: [],
	unmetDependencies: 0,
	threadId: null,
	result: null,
	completedAt: null,
};
const other = {
	...base,
	id: "other",
	title: "Table units",
	progress: { status: "blocked" as const, text: "Need table" },
};
const done = {
	...base,
	id: "saved",
	title: "Draft A",
	result: "All seven match",
	completedAt: at,
	completedBy: "knight",
	sourceConversationId: "first",
	sourceNumber: 1,
	completionConversationId: "later",
	completionNumber: 2,
	threadId: "original",
	commentCount: 1,
};
const comment = {
	id: "a",
	threadId: "original",
	text: "Original discussion",
	agent: "scribe",
	at,
};
const json = (value: unknown, status = 200) => Response.json(value, { status });
const posts: { path: string; body: Record<string, unknown> }[] = [];
const reads: URL[] = [];
let page: TestPage;
let restore: () => void;
let entry: TaskTodoView;
let notes: (Omit<typeof comment, "agent"> & { agent: string | null })[];
let read: (
	path: string,
	q: URLSearchParams,
) => Response | Promise<Response> | undefined;
let send: (path: string) => Response | Promise<Response>;
const find = (selector: string) => inReach(page.container, selector);
const text = () => page.container.textContent;
const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(el) =>
			el.getAttribute("aria-label") === label ||
			el.textContent.trim() === label,
	);
const click = (name: string) => page.click(button(name) ?? null);
const value = (selector = "textarea") =>
	(find(selector) as HTMLTextAreaElement | null)?.value;
async function type(value: string, selector = "textarea") {
	const input = find(selector);
	if (!input) throw new Error(`Missing ${selector}`);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(input),
			"value",
		)?.set?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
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
	clearDrafts();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
	Reflect.set(globalThis, "EventSource", events);
});
async function boot(
	width = 1440,
	key = current,
	mode: "normal" | "standing" | "legacy" = "normal",
) {
	viewport(width);
	ready("owner");
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(key)}`,
	);
	entry = base;
	notes = [];
	reads.length = posts.length = 0;
	read = () => undefined;
	send = () => json({}, 400);
	const view = mode === "standing" ? { ...task, standing: true } : task;
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname.slice(1);
		if (path === "api/config")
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
		if (path === "api/rooms")
			return json({
				rooms: [
					{
						key: coordinator,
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
		if (path === "api/workspace") return json({ roots: [] });
		if (!path.startsWith("api/tasks"))
			return json({ messages: [], more: false });
		if (new Headers(init?.headers).get("x-task-principal") !== "owner")
			return json({}, 403);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			return send(path);
		}
		reads.push(url);
		const override = read(path, url.searchParams);
		if (override) return override;
		if (path === "api/tasks")
			return json({
				tasks: [view],
				rules,
				more: false,
				campaigns: true,
				...(mode !== "legacy" && { todos: true }),
			});
		if (path === root) return json(view);
		if (path === "api/tasks/status") return json({ cards: [] });
		for (const [i, s] of task.sessions.entries()) {
			if (path === `${root}/campaign-history/${s.conversationId}`)
				return json({
					...s,
					number: i + 1,
					startedAt: at,
					title: task.title,
					preview: "",
					closed: false,
					total: 2,
					closing: null,
				});
			if (path === `${root}/sessions/${s.conversationId}/history`)
				return json({
					session: s,
					messages: [
						{
							id: "m",
							turnId: "turn",
							role: "assistant",
							text: `Private ${s.conversationId}`,
							at,
							files: [],
						},
					],
				});
		}
		for (const scope of [board, standing]) {
			if (path === scope)
				return json({ todos: [entry, other], total: 2, more: false });
			for (const target of [entry, other]) {
				if (path === `${scope}/${target.id}`) return json(target);
				if (path === `${scope}/${target.id}/discussion`)
					return json({
						threadId: target.threadId,
						comments: target.id === entry.id ? notes : [],
						more: false,
					});
			}
		}
		if (path.endsWith("/assignments"))
			return json({ assignments: [], more: false });
		if (path === completed)
			return json({ todos: [done], total: 1, more: false });
		if (path === `${completed}/saved`) return json(done);
		if (path === `${completed}/saved/discussion`)
			return json({ threadId: "original", comments: [comment], more: false });
		return json({ entries: [], more: false });
	}) as typeof fetch);
	restore = () => mock.mockRestore();
	await page.render(<App />);
	await page.act(() => Bun.sleep(20));
}

test("only the selected campaign's open items are pinned above its scroll area; viewing and folding do not write", async () => {
	await boot();
	expect(text()).toContain("Private first");
	expect(text()).toContain("Check sources");
	expect(text()).toContain("Editor");
	expect(text()).toContain("raw data");
	expect(text()).toContain("Need table");
	expect(find(".campaign-thread .task-content")?.textContent).not.toContain(
		base.title,
	);
	expect(find(".steady-pane[data-shown] > .task-index")).toBeTruthy();
	await click("Open to-dos for this campaign");
	expect(button(base.title)).toBeUndefined();
	await click("Open to-dos for this campaign");
	await click(base.title);
	expect(text()).not.toContain("Private first");
	expect(text()).toContain("The first comment starts this discussion.");
	expect(button("Complete")).toBeUndefined();
	expect(
		reads
			.filter((u) => u.pathname.endsWith("/todos"))
			.every(
				(u) =>
					u.pathname === `/${board}` && u.searchParams.get("limit") === "25",
			),
	).toBe(true);
	expect(posts).toEqual([]);
});

test("create on the exact open board with explicit assignee and optional prerequisite, never dispatch", async () => {
	await boot();
	await click("New to-do");
	await type("Review units", "dialog textarea");
	await page.click(find('dialog [aria-label="Gawain"]'));
	await page.click(find('dialog [aria-label="Table units"]'));
	send = () =>
		json({ ...base, title: "Review units", assignee: "knight", id: "new" });
	await click("Add to-do");
	expect(posts).toEqual([
		{
			path: board,
			body: { title: "Review units", assignee: "knight", dependsOn: ["other"] },
		},
	]);
});

test("phone: first comment, assignment and another comment keep the same thread and never start a turn", async () => {
	await boot(390);
	await click(base.title);
	expect(find(".steady-pane[data-detail] .task-workspace")).toBeTruthy();
	expect(find(".task-index")).toBeNull();
	await type("Check the table");
	send = (path) => {
		if (path === `${item}/assign`) {
			entry = {
				...entry,
				assignee: "knight",
				version: 6,
				assignmentVersion: 6,
			};
			return json(entry);
		}
		entry = { ...entry, threadId: "original" };
		const note = {
			...comment,
			id: String(notes.length),
			text: String(posts.at(-1)?.body.text),
			agent: null,
		};
		notes.unshift(note);
		return json(note);
	};
	await click("Post comment");
	expect(text()).toContain("Check the table");
	expect(value()).toBe("");
	await click("Change assignee");
	await page.click(find('dialog [aria-label="Gawain"]'));
	expect(text()).toContain("does not wake");
	await click("Reassign to Gawain");
	expect(text()).toContain("Check the table");
	expect(text()).toContain("Gawain");
	await type("One more source");
	await click("Post comment");
	expect(posts).toEqual([
		{
			path: `${item}/discussion`,
			body: { text: "Check the table", assignmentVersion: 2 },
		},
		{ path: `${item}/assign`, body: { assignee: "knight", version: 5 } },
		{
			path: `${item}/discussion`,
			body: { text: "One more source", assignmentVersion: 6 },
		},
	]);
});

test("only explicit Start dispatches once; Stop uses its exact request even after revision and navigation", async () => {
	await boot();
	await click(base.title);
	const pending = Promise.withResolvers<Response>();
	send = (path) =>
		path.endsWith("/start") ? pending.promise : json({ stopped: true });
	await page.act(() => {
		button("Start work")?.click();
		button("Start work")?.click();
	});
	expect(posts).toEqual([
		{
			path: `${item}/start`,
			body: { version: 5, requestId: expect.any(String) },
		},
	]);
	const requestId = posts[0]?.body.requestId;
	expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
	entry = { ...base, version: 6 };
	await click("Back to campaign 1");
	await click(other.title);
	expect(button("Stop")).toBeUndefined();
	await click("Back to campaign 1");
	await click(base.title);
	await click("Stop");
	expect(posts[1]).toEqual({ path: `${item}/stop`, body: { requestId } });
	await page.act(() => pending.resolve(json({ status: "stopped" })));
	expect(posts).toHaveLength(2);
	expect(button("Start work")).toBeDefined();
});

test("item, sibling and main drafts stay separate; Files returns to the exact item; denial erases it", async () => {
	await boot(390);
	await type("main draft");
	await click(base.title);
	await type("item draft");
	await click("Back to campaign 1");
	expect(value()).toBe("main draft");
	await click(other.title);
	expect(value()).toBe("");
	await click("Back to campaign 1");
	await click(base.title);
	expect(value()).toBe("item draft");
	const path = window.location.pathname;
	await page.act(() => navigate("workspace"));
	await page.act(() => Bun.sleep(20));
	expect(find(".topbar .work-back")?.getAttribute("href")).toBe(path);
	await page.click(find(".topbar .work-back"));
	expect(value()).toBe("item draft");
	read = (p) => (p === item ? json({}, 404) : undefined);
	await page.act(() => tapFrame({ type: "changed" }));
	expect(text()).not.toContain(base.title);
	expect(find("textarea")).toBeNull();
	expect(button("Start work")).toBeUndefined();
	read = () => undefined;
	await page.act(() => tapFrame({ type: "changed" }));
	expect(value()).toBe("");
	expect(posts).toEqual([]);
});

test("Files cannot inherit an assignment page or restore one after access changes", async () => {
	await boot(390);
	entry = { ...base, createdBy: { kind: "worker", agent: "private-writer" } };
	const log = `${item}/assignments`;
	const late = Promise.withResolvers<Response>();
	read = (path, query) =>
		path !== log
			? undefined
			: query.has("cursor")
				? late.promise
				: json({
						assignments: [
							{
								assignmentVersion: 2,
								actor: { kind: "owner" },
								previousAssignee: "private-previous",
								assignee: "scribe",
								at,
							},
						],
						more: true,
						cursor: "earlier",
					});
	await click(base.title);
	expect(text()).toContain("private-writer");
	expect(text()).toContain("private-previous");
	await click("Load earlier assignments");
	reads.length = 0;
	await page.act(() => navigate("workspace"));
	await page.act(() => Bun.sleep(20));
	expect(reads.some((u) => u.pathname.endsWith("/assignments"))).toBe(false);
	// The to-do stays open behind the files, without its assignments.
	const files = find(".steady-pane[data-shown]")?.textContent;
	expect(files).toContain("Files");
	expect(files).not.toContain("private-writer");
	expect(text()).not.toContain("private-previous");
	read = (path) => (path === log ? json({}, 404) : undefined);
	await page.click(find(".topbar .work-back"));
	await page.act(() =>
		late.resolve(
			json({
				assignments: [
					{
						assignmentVersion: 1,
						actor: entry.createdBy,
						previousAssignee: null,
						assignee: "private-previous",
						at,
					},
				],
				more: false,
			}),
		),
	);
	expect(text()).toContain("Assignment history unavailable.");
	expect(text()).not.toContain("private-previous");
	expect(posts).toEqual([]);
});

test("a standing item is read under its board, not the latest campaign; old hosts have no controls or probes", async () => {
	await boot(1440, "overview:book", "standing");
	await click(base.title);
	expect(reads.some((u) => u.pathname === `/${standing}/source`)).toBe(true);
	expect(reads.some((u) => u.pathname.includes("/campaigns/later/todos"))).toBe(
		false,
	);
	expect(button("New to-do")).toBeUndefined();
	expect(posts).toEqual([]);
});
test("campaign hosts without the todo capability do not probe for it", async () => {
	await boot(390, current, "legacy");
	expect(text()).toContain("Private first");
	expect(button("New to-do")).toBeUndefined();
	expect(reads.some((u) => u.pathname.includes("todos"))).toBe(false);
});

test("completed search follows opaque pages and resets; exact result, origin and completion are distinct", async () => {
	await boot(1440, "task:book");
	read = (path, q) =>
		path === completed && q.get("query") === "A & B"
			? json(
					q.has("cursor")
						? { todos: [done], total: 2, more: false }
						: {
								todos: [{ ...done, id: "another", title: "Draft B" }],
								total: 2,
								more: true,
								cursor: "one & two",
							},
				)
			: undefined;
	await page.click(find(".page-tabs button:last-child"));
	const search = 'input[aria-label="Search completed to-dos"]';
	await type("A & B", search);
	await click("Load more");
	const query = reads
		.filter((u) => u.pathname === `/${completed}`)
		.at(-1)?.searchParams;
	expect(query?.get("query")).toBe("A & B");
	expect(query?.get("cursor")).toBe("one & two");
	await click(done.title);
	expect(text()).toContain(done.result);
	expect(text()).toContain("Gawain");
	expect(text()).toContain("Completed in campaign 2");
	expect(text()).toContain("Original discussion");
	expect(button("Start work")).toBeUndefined();
	expect(find("textarea")).toBeNull();
	await type("other", search);
	expect(
		reads
			.filter((u) => u.pathname === `/${completed}`)
			.at(-1)
			?.searchParams.has("cursor"),
	).toBe(false);
	await click(done.title);
	await click("Open source campaign 1");
	expect(text()).toContain("Private first");
	expect(posts).toEqual([]);
});

test("phone: a result with no completion campaign makes no claim; discussion denial hides the record", async () => {
	await boot(390, "task:book");
	const standalone = {
		...done,
		completionConversationId: null,
		completionNumber: null,
	};
	read = (path) =>
		path === completed
			? json({ todos: [standalone], total: 1, more: false })
			: path === `${completed}/saved`
				? json(standalone)
				: undefined;
	await page.click(find(".page-tabs button:last-child"));
	await click(done.title);
	expect(text()).toContain(done.result);
	expect(text()).not.toContain("Completed in campaign");
	expect(text()).toContain("Original discussion");
	expect(find('input[aria-label="Search completed to-dos"]')).toBeNull();
	read = (path) => (path.endsWith("/discussion") ? json({}, 404) : undefined);
	await page.act(() => tapFrame({ type: "changed" }));
	expect(text()).not.toContain(done.result);
	expect(text()).not.toContain(comment.text);
	expect(posts).toEqual([]);
});

test("a reassignment cannot reuse a prior gesture, assignment form or unsent discussion", async () => {
	await boot(390);
	await click(base.title);
	await type("for Scribe");
	const start = button("Start work");
	if (!start) throw new Error("missing start");
	await click("Change assignee");
	await page.click(find('dialog [aria-label="Gawain"]'));
	const apply = button("Reassign to Gawain");
	if (!apply) throw new Error("missing assignment action");
	entry = { ...base, version: 7, assignmentVersion: 7, assignee: "knight" };
	await page.act(() => tapFrame({ type: "changed" }));
	await page.act(() => {
		start.click();
		apply.click();
	});
	expect(button("Reassign to Gawain") === undefined).toBe(true);
	expect(find("dialog .todo-sheet") === null).toBe(true);
	expect(value()).toBe("");
	expect(posts).toEqual([]);
});

test("only authorized thread pages append in order, and a changed login hides the item and draft", async () => {
	await boot(390);
	entry = { ...base, threadId: "original" };
	read = (path, q) =>
		path === `${item}/discussion`
			? json(
					q.get("cursor") === "more & earlier"
						? { threadId: "original", comments: [comment], more: false }
						: {
								threadId: "original",
								comments: [{ ...comment, id: "new", text: "Latest note" }],
								more: true,
								cursor: "more & earlier",
							},
				)
			: undefined;
	await click(base.title);
	expect(text()).not.toContain(comment.text);
	await click("Load earlier comments");
	expect(text()).toContain(comment.text);
	expect(text().indexOf(comment.text)).toBeLessThan(
		text().indexOf("Latest note"),
	);
	await type("draft");
	const late = Promise.withResolvers<Response>();
	read = (path) => (path === item ? late.promise : undefined);
	await page.act(() => tapFrame({ type: "changed" }));
	await page.act(() => {
		ready("stranger");
	});
	await page.act(() => late.resolve(json(entry)));
	expect(text()).not.toContain(base.title);
	expect(text()).not.toContain(comment.text);
	expect(value()).toBeUndefined();
	expect(posts).toEqual([]);
});

test("a lost start receipt retains only the original stop key, with no automatic start or retry", async () => {
	await boot();
	await click(base.title);
	send = (path) =>
		path.endsWith("/start") ? json({}, 500) : json({ stopped: false });
	await click("Start work");
	expect(button("Start work")).toBeUndefined();
	await click("Stop");
	expect(posts[1]).toEqual({
		path: `${item}/stop`,
		body: { requestId: posts[0]?.body.requestId },
	});
	expect(posts).toHaveLength(2);
});

test("coordinator choice opens only a reviewable draft and cannot overwrite unsent text", async () => {
	await boot(390);
	await click(base.title);
	keepDraft(coordinator, "My private draft");
	await click("Change assignee");
	await page.click(find('dialog [aria-label="Let Guide decide"]'));
	await click("Review draft with Guide");
	expect(draftOf(coordinator)).toBe("My private draft");
	keepDraft(coordinator, "");
	await click("Review draft with Guide");
	expect(draftOf(coordinator)).toContain(base.id);
	expect(draftOf(coordinator)).not.toContain("Private brief");
	expect(posts).toEqual([]);
});
