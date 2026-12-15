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
	type TaskDetailView,
	type TaskHistoryView,
	type TaskSessionView,
	type TaskStatusCardView,
	type TaskUpdateInput,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { api } from "./lib/api.ts";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { loadBuiltInMessages } from "./lib/messages.ts";
import { navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { recoveryCases } from "./task-board-recovery.cases.ts";

const at = "2026-10-12T01:00:00Z";
const guide: RoomView = {
	key: "app:agent.guide",
	kind: "agent",
	name: "guide",
	coordinator: true,
	displayName: "The guide",
	home: true,
	readOnly: false,
	typing: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
};
const config: ConfigView = {
	title: "Workspace",
	timeZone: "UTC",
	mountPath: "/app",
	panes: ["rooms"],
	app: {
		protocol: "test",
		surface: "app",
		taskWorkspace: true,
		openCoordinator: true,
	},
};
const rules = [{ name: "writer", displayName: "Copy" }];
const link = (
	conversationId: string,
	assignmentVersion = 3,
): TaskSessionView => ({
	taskId: "brief",
	agent: "writer",
	createdAt: at,
	conversationId,
	assignmentVersion,
});
const a = link("A /?#");
const b = link("B");
const past = link("past", 1);
const task = (patch: Partial<TaskDetailView> = {}): TaskDetailView => ({
	id: "brief",
	title: "Write copy",
	assignee: "writer",
	version: 5,
	assignmentVersion: 3,
	status: "open",
	createdAt: at,
	updatedAt: at,
	description: "Two pages",
	handoff: "Public brief",
	progress: "Proofread",
	sessions: [past, a, b],
	history: [
		{
			agent: null,
			version: 2,
			at,
			change: { kind: "progress", text: "Check sources" },
		},
	],
	...patch,
});
const root = "api/tasks/brief";
const sessions = `${root}/sessions`;
const path = (s: TaskSessionView) =>
	`${sessions}/${encodeURIComponent(s.conversationId)}`;
const message = (
	text: string,
	role: TaskHistoryView["messages"][number]["role"] = "assistant",
): TaskHistoryView["messages"][number] => ({
	id: text,
	turnId: "one",
	at,
	text,
	role,
	files: [],
});
const base = "api/tasks?previews=1";
const json = (value: unknown, status = 200) => Response.json(value, { status });
interface Post {
	path: string;
	body: Record<string, unknown>;
}
let book: TaskDetailView[];
let cards: TaskStatusCardView[];
let page: TestPage;
let restore: () => void;
let gets: string[];
let posts: Post[];
let post: (value: Post) => Response | Promise<Response>;
let read: (url: string) => Response | Promise<Response> | undefined;
function ready(principal = "owner") {
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
}
const find = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const text = () => page.container.textContent;
const button = (name: string) =>
	[...page.container.querySelectorAll("button")].find(
		(el) =>
			el.getAttribute("aria-label") === name || el.textContent.trim() === name,
	) ?? null;
const click = (name: string) => page.click(button(name));
const go = (key?: string) => page.act(() => navigate("tasks", key));
const field = () =>
	page.container.querySelector(
		".task-composer textarea",
	) as HTMLTextAreaElement | null;
async function type(value: string, selector = ".task-composer textarea") {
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
const changed = () => page.act(() => tapFrame({ type: "task_status_changed" }));
async function boot(key?: string, settings = config) {
	window.history.replaceState(
		null,
		"",
		`/app/tasks${key ? `/${encodeURIComponent(key)}` : ""}`,
	);
	const spy = spyOn(api, "config").mockResolvedValue(settings);
	await page.render(<App />);
	await page.act(async () => {
		await Bun.sleep(30);
	});
	spy.mockRestore();
}
beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./pages/room.tsx"),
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
	book = [task()];
	cards = [];
	gets = [];
	posts = [];
	read = () => undefined;
	post = () => json({}, 409);
	const rooms = spyOn(api, "rooms").mockResolvedValue({
		rooms: [guide],
		hidden: [],
		folders: [],
		pins: [],
	});
	const history = spyOn(api, "messages").mockResolvedValue({
		messages: [],
		cards: [],
		more: false,
	});
	const commands = spyOn(api, "roomCommands").mockResolvedValue({
		commands: [],
	});
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = String(input);
		if (init?.method === "POST") {
			const write = { path: url, body: JSON.parse(String(init.body)) };
			posts.push(write);
			return post(write);
		}
		if (!url.startsWith("api/tasks")) return json({}, 404);
		gets.push(url);
		const custom = read(url);
		if (custom) return custom;
		if (url === "api/tasks/status") return json({ cards });
		if (url === base) return json({ tasks: book, rules });
		if (url.startsWith(`${base}&query=`)) return json({ tasks: [], rules });
		for (const entry of book) {
			if (url === `api/tasks/${entry.id}`) return json(entry);
			for (const s of entry.sessions) {
				if (url.startsWith(`${path(s)}/history?`))
					return json({
						session: s,
						messages:
							s.conversationId === "new"
								? []
								: [message(`Reply ${s.conversationId}`)],
					});
			}
		}
		return json({}, 404);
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
	await loadBuiltInMessages(undefined);
});

const fixture = () => ({
	page,
	posts,
	task,
	link,
	message,
	boot,
	go,
	click,
	find,
	type,
	field,
	changed,
	setBook: (value: TaskDetailView[]) => {
		book = value;
	},
	setPost: (handler: typeof post) => {
		post = handler;
	},
	setRead: (handler: typeof read) => {
		read = handler;
	},
});
export type BoardFixture = ReturnType<typeof fixture>;
recoveryCases(fixture);

test("board routes require an enabled owner app; the list returns to the same listed primary", async () => {
	for (const settings of [
		{
			...config,
			app: { protocol: "test", surface: "app", openCoordinator: true as const },
		},
		{ ...config, tier: "member" as const },
	]) {
		await boot(undefined, settings);
		expect(find(".task-workspace")).toBeNull();
		expect(gets).toEqual([]);
		await page.render(null);
	}
	await boot();
	expect(find(".task-index")).not.toBeNull();
	expect(find(".rail,.tabbar,.topbar")).toBeNull();
	expect(gets).toContain(base);
	await click("The guide");
	expect(window.location.pathname).toBe("/app/");
	expect(find(".room-head h1")?.textContent).toBe("The guide");
	expect(posts).toEqual([]);
});

test("the live gate takes precedence even on a direct chat link", async () => {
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
	await boot("B");
	expect(find(".task-workspace")).toBeNull();
	expect(gets).toEqual([]);
});

test("deep links read the exact assignment and all pages, with scoped downloads and a distinct handoff author", async () => {
	read = (url) => {
		if (!url.startsWith(`${path(a)}/history?`)) return;
		const params = new URL(url, "http://localhost").searchParams;
		if (params.get("limit") !== "25") return json({}, 400);
		return params.get("after") === "c&1"
			? json({
					session: a,
					messages: [
						{
							...message("Result"),
							files: [{ id: "file/#", name: "result.txt", size: 4 }],
						},
					],
				})
			: json({
					session: a,
					messages: [message("Instructions", "handoff")],
					next: "c&1",
				});
	};
	await boot(a.conversationId);
	expect(find(".task-history")?.textContent).toContain("Handoff");
	expect(find(".task-history")?.textContent).not.toContain("You");
	expect(find(".task-history a[download]")?.getAttribute("href")).toBe(
		`${path(a)}/files/file%2F%23`,
	);
	expect(text()).toContain("Check sources");
	await go("past");
	expect(text()).toContain("Reply past");
	expect(field()).toBeNull();
	await go("missing");
	expect(text()).toContain("Task unavailable.");
	expect(find(".task-history")).toBeNull();
	await go("task:missing");
	expect(text()).toContain("Task unavailable.");
	await go("task:brief");
	expect(text()).toContain("Reply B");
	expect(posts).toEqual([]);
});

test("server search includes old names and files, never runs or selects, and ignores late matches", async () => {
	const late = Promise.withResolvers<Response>();
	read = (url) =>
		url === `${base}&query=old`
			? late.promise
			: url === `${base}&query=file%26name`
				? json({ tasks: book, rules })
				: undefined;
	await boot();
	await type("old", ".task-index input");
	await type("file&name", ".task-index input");
	expect(text()).toContain("Write copy");
	await page.act(() => late.resolve(json({ tasks: [], rules })));
	expect(text()).toContain("Write copy");
	expect(find(".task-history")).toBeNull();
	expect(posts).toEqual([]);
});

test("blank creation and assigning a rule never run a turn; only real first text starts a blank task with the receipt version", async () => {
	book = [];
	post = ({ path: url }) => {
		if (url === "api/tasks") {
			book = [
				task({
					title: "",
					description: "",
					assignee: null,
					handoff: "",
					assignmentVersion: 1,
					version: 1,
					sessions: [],
				}),
			];
			return json(book[0]);
		}
		if (url === root) {
			book = [task({ title: "", description: "", handoff: "", sessions: [] })];
			return json(book[0]);
		}
		if (url === sessions) {
			book = [
				task({
					title: "",
					description: "",
					handoff: "",
					sessions: [link("new")],
					version: 6,
				}),
			];
			return json({ session: link("new"), version: 6 });
		}
		return json({ session: link("new"), version: 6, status: "answered" });
	};
	await boot();
	await click("Blank task");
	expect(text()).toContain("Let The guide decide");
	await click("Create");
	expect(posts).toEqual([
		{ path: "api/tasks", body: { title: "", assignee: null } },
	]);
	await click("Assign rule");
	await page.click(find('dialog label:nth-of-type(2) input[type="radio"]'));
	await click("Assign");
	expect(posts.slice(1)).toEqual([
		{
			path: root,
			body: { version: 1, change: { kind: "assign", agent: "writer" } },
		},
	]);
	expect(text()).toContain("Rule: Copy");
	expect(button("Start knight")).toBeNull();
	await type("Real request");
	await click("Send");
	expect(posts.slice(2)).toEqual([
		{ path: sessions, body: { version: 5, assignmentVersion: 3 } },
		{
			path: `${sessions}/new/send`,
			body: { version: 6, assignmentVersion: 3, text: "Real request" },
		},
	]);
	expect(window.location.pathname).toBe("/app/tasks/new");
});

test("new chat only allocates, explicit start sends no invented text, and a live turn can be stopped independently", async () => {
	const result = Promise.withResolvers<Response>();
	const fresh = link("new");
	post = ({ path: url }) => {
		if (url === sessions) {
			book = [task({ version: 6, sessions: [past, a, b, fresh] })];
			return json({ session: fresh, version: 6 });
		}
		if (url.endsWith("/start")) return result.promise;
		if (url.endsWith("/stop")) return json({ stopped: true });
		return json({ session: b, version: 6, status: "answered" });
	};
	await boot("B");
	await click("New conversation");
	expect(posts).toEqual([
		{ path: sessions, body: { version: 5, assignmentVersion: 3 } },
	]);
	await click("Start knight");
	expect(posts.at(-1)).toEqual({
		path: `${sessions}/new/start`,
		body: { version: 6, assignmentVersion: 3 },
	});
	await go("B");
	await type("Another");
	await click("Wake and send");
	expect(posts.at(-1)).toEqual({
		path: `${path(b)}/send`,
		body: { version: 6, assignmentVersion: 3, text: "Another" },
	});
	await go("new");
	await click("Stop");
	expect(posts.at(-1)).toEqual({
		path: `${sessions}/new/stop`,
		body: { assignmentVersion: 3 },
	});
	await page.act(() =>
		result.resolve(json({ session: fresh, version: 6, status: "stopped" })),
	);
	expect(posts).toHaveLength(4);
});

test("only a closed current chat resumes; conflict reloads without resending or losing this chat's draft", async () => {
	book = [task({ status: "archived" })];
	const refused = Promise.withResolvers<Response>();
	post = () => refused.promise;
	await boot("past");
	expect(field()).toBeNull();
	await go(a.conversationId);
	await type("Continue");
	const resume = button("Reopen and send");
	await page.click(resume);
	await page.click(resume);
	expect(posts).toEqual([
		{
			path: `${path(a)}/resume`,
			body: { version: 5, assignmentVersion: 3, text: "Continue" },
		},
	]);
	await go("B");
	await type("Other draft");
	book = [task({ version: 7 })];
	await page.act(() => refused.resolve(json({}, 409)));
	expect(field()?.value).toBe("Other draft");
	await go(a.conversationId);
	expect(field()?.value).toBe("Continue");
	expect(posts).toHaveLength(1);
	post = () => json({ session: a, version: 7, status: "answered" });
	await click("Wake and send");
	expect(posts.at(-1)).toEqual({
		path: `${path(a)}/send`,
		body: { version: 7, assignmentVersion: 3, text: "Continue" },
	});
	expect(field()?.value).toBe("");
});

test("menu writes ledger decisions with current revisions; reassignment uses only the explicit summary", async () => {
	post = ({ body }) => {
		const { change } = body as unknown as TaskUpdateInput;
		const item = book[0] ?? task();
		const next = task({ ...item, version: item.version + 1 });
		if (change.kind === "complete") next.status = "completed";
		if (change.kind === "archive") next.status = "archived";
		if (change.kind === "reopen") next.status = "open";
		if (change.kind === "assign") next.assignmentVersion = next.version;
		book = [next];
		return json(next);
	};
	await boot("B");
	const menu = async (name: string) => {
		await click("Task actions");
		await click(name);
	};
	await menu("Edit task");
	await type("A title", "dialog input");
	await click("Save");
	await menu("Update progress");
	await type("Review", "dialog textarea");
	await click("Save");
	await menu("Complete");
	await menu("Archive");
	await menu("Reopen");
	await menu("Assign rule");
	await page.click(find('dialog label:nth-of-type(2) input[type="radio"]'));
	await type("Selected only", "dialog textarea");
	await click("Assign");
	expect(posts).toEqual(
		[
			{ kind: "edit", title: "A title", description: "Two pages" },
			{ kind: "progress", text: "Review" },
			{ kind: "complete" },
			{ kind: "archive" },
			{ kind: "reopen" },
			{ kind: "assign", agent: "writer", handoff: "Selected only" },
		].map((change, i) => ({ path: root, body: { version: i + 5, change } })),
	);
	expect(find(".task-history")).toBeNull();
	expect(text()).toContain("Rule: Copy");
});

test("live status and reconnect refresh the book; a late history or previous owner cannot publish into the next view", async () => {
	const late = Promise.withResolvers<Response>();
	read = (url) =>
		url.startsWith(`${path(a)}/history?`) ? late.promise : undefined;
	await boot(a.conversationId);
	await go("B");
	await type("Private");
	await page.act(() =>
		late.resolve(json({ session: a, messages: [message("Wrong chat")] })),
	);
	expect(text()).not.toContain("Wrong chat");
	cards = [
		{
			...b,
			status: "running",
			revision: 1,
			placement: 1,
			placedAt: at,
			updatedAt: at,
			title: "Writing",
			readOnly: false,
		},
	];
	await changed();
	expect(button("Stop")).not.toBeNull();
	cards = [];
	book = [task({ title: "Reconnected", version: 7 })];
	await page.act(() => ready());
	expect(text()).toContain("Reconnected");
	expect(field()?.value).toBe("Private");
	const old = Promise.withResolvers<Response>();
	read = (url) => (url === base ? old.promise : undefined);
	await changed();
	read = () => undefined;
	book = [];
	await page.act(() => ready("another"));
	await page.act(() => old.resolve(json({ tasks: [task()], rules })));
	expect(text()).not.toContain("Write copy");
	expect(field()).toBeNull();
	book = [task()];
	await page.act(() => ready("owner"));
	expect(field()?.value).toBe("");
});

test("a failed first send leaves the draft on the prepared chat, and retry never allocates a second chat", async () => {
	book = [task({ sessions: [] })];
	const fresh = link("new");
	post = ({ path: url }) => {
		if (url === sessions) {
			book = [task({ version: 6, sessions: [fresh] })];
			return json({ session: fresh, version: 6 });
		}
		return json({}, 409);
	};
	await boot("task:brief");
	await type("Custom text");
	await click("Send");
	expect(field()?.value).toBe("Custom text");
	expect(posts).toHaveLength(2);
	post = () => json({ session: fresh, version: 6, status: "answered" });
	await click("Send");
	expect(posts[2]).toEqual(posts[1]);
	expect(field()?.value).toBe("");
});

test("mismatched history and failed reads fail closed with an explicit retry", async () => {
	read = (url) =>
		url.startsWith(`${path(b)}/history?`)
			? json({ session: past, messages: [message("Different chat")] })
			: undefined;
	await boot("B");
	expect(text()).not.toContain("Different chat");
	expect(field()).toBeNull();
	read = () => undefined;
	await click("Try again");
	expect(text()).toContain("Reply B");
	expect(posts).toEqual([]);
});

test("a refused metadata update keeps its fields through a newer revision", async () => {
	await boot("B");
	await click("Task actions");
	await click("Edit task");
	await type("Keep this", "dialog input");
	post = () => {
		book = [task({ version: 8 })];
		return json({}, 409);
	};
	await click("Save");
	expect(
		page.container.querySelector<HTMLInputElement>("dialog input")?.value,
	).toBe("Keep this");
	expect(posts).toHaveLength(1);
	post = () => json(task({ version: 9, title: "Keep this" }));
	await click("Save");
	expect(posts.at(-1)?.body.version).toBe(8);
	expect(text()).toContain("Keep this");
});

test("an inconsistent exact link never exposes a start button, a file or the first-message composer", async () => {
	book = [task({ sessions: [{ ...b, agent: "different" }] })];
	await boot("B");
	expect(text()).toContain("Task unavailable.");
	expect(button("Start knight")).toBeNull();
	expect(field()).toBeNull();
	expect(gets.some((url) => url.includes("/history?"))).toBe(false);
});

test("an allocation finishing after a principal change cannot navigate or launch a turn", async () => {
	book = [task({ sessions: [] })];
	const late = Promise.withResolvers<Response>();
	post = () => late.promise;
	await boot("task:brief");
	await click("Start knight");
	book = [];
	await page.act(() => ready("another"));
	await page.act(() =>
		late.resolve(json({ session: link("new"), version: 6 })),
	);
	expect(posts).toHaveLength(1);
	expect(window.location.pathname).toBe("/app/tasks/task%3Abrief");
	expect(text()).not.toContain("Write copy");
});
