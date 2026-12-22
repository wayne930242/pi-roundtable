import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL_VERSION,
	type RoomView,
	type TaskDetailView,
	type TaskSessionView,
	type TaskUpdateInput,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { segmentKey } from "./lib/work-segment.ts";
import { handoffRaces } from "./work-handoff-races.cases.ts";
import { viewport } from "./workspace-fixture.tsx";

const now = "2026-10-12T01:00:00Z";
const guide: RoomView = {
	key: "app:agent.guide",
	kind: "agent",
	name: "guide",
	displayName: "Guide",
	home: true,
	coordinator: true,
	typing: false,
	stoppable: false,
	readOnly: false,
	mode: { yolo: false, longRunning: false },
};
const rules = [
	{ name: "reader", displayName: "Reader" },
	{ name: "writer", displayName: "Writer" },
];
const session: TaskSessionView = {
	taskId: "entry",
	agent: "reader",
	conversationId: "one",
	assignmentVersion: 1,
	createdAt: now,
};
const draft = (patch: Partial<TaskDetailView> = {}): TaskDetailView => ({
	id: "entry",
	version: 1,
	assignmentVersion: 1,
	title: "A brief",
	description: "Keep exactly this.",
	assignee: "reader",
	work: {},
	history: [],
	sessions: [],
	createdAt: now,
	updatedAt: now,
	status: "open",
	progress: "",
	handoff: "",
	...patch,
});
const opened = () =>
	draft({
		version: 2,
		work: {
			initial: { ...session, version: 1, document: "Keep exactly this." },
		},
		sessions: [session],
	});
/** The request that makes a task, which one lost answer does not turn into two. */
const made = expect.any(String);
const root = "api/tasks/entry";
const raw = "Other **chosen** end.\nDo not deliver the rest.";
const source = {
	kind: "archive",
	room: "app:agent.writer",
	generation: "a".repeat(64),
	segment: 41,
} as const;
const json = (value: unknown, status = 200) => Response.json(value, { status });
interface Post {
	path: string;
	body: Record<string, unknown>;
}
let page: TestPage;
let reset: () => void;
let task: TaskDetailView | undefined;
let deny: boolean;
let posts: Post[];
let post: (value: Post) => Response | Promise<Response>;
const events = globalThis.EventSource;
const get = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const button = (name: string) =>
	[...page.container.querySelectorAll("button")].find(
		(b) =>
			b.getAttribute("aria-label") === name || b.textContent.trim() === name,
	);
const click = (name: string) => page.click(button(name) ?? null);
const go = (key?: string) => page.act(() => navigate("tasks", key));
const edit = async (selector: string, text: string) => {
	const el = get(selector);
	if (!el) throw new Error(`Missing ${selector}`);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set?.call(el, text);
		el.dispatchEvent(
			new Event(el.tagName === "SELECT" ? "change" : "input", {
				bubbles: true,
			}),
		);
	});
};
const value = (selector: string) =>
	(get(selector) as HTMLTextAreaElement | null)?.value;
const documentField = ".handoff-editor textarea[name=document]";
const rule = ".handoff-editor select";
const first = '[data-pane="board"] .composer textarea';
const log = '[data-pane="board"] .turns';
/** An empty conversation with a knight: the sheet of a new task, without words. */
const speak = async (name: string) => {
	await click(name);
	await click("Start");
};
/** A branch, and the switch to the original text, are in the menu of the page. */
const menu = async (name: string) => {
	await click("Task actions");
	await click(name);
};
const changed = () => page.act(() => tapFrame({ type: "changed" }));
function ready(principal = "owner") {
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
}
beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./pages/task-board.tsx"),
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
afterEach(async () => {
	await page.render(null);
	reset();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
	Reflect.set(globalThis, "EventSource", events);
});
async function boot(key?: string, entry?: TaskDetailView, width = 1440) {
	viewport(width);
	ready();
	task = entry;
	deny = false;
	posts = [];
	post = () => json({}, 409);
	window.history.replaceState(
		null,
		"",
		`/app/tasks${key ? `/${encodeURIComponent(key)}` : ""}`,
	);
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = String(input);
		if (path === "api/config")
			return json({
				title: "Work",
				panes: ["rooms"],
				mountPath: "/app",
				timeZone: "UTC",
				tier: "owner",
				app: {
					protocol: "test",
					surface: "app",
					taskWorkspace: true,
					openCoordinator: true,
				},
			});
		if (path === "api/rooms")
			return json({ rooms: [guide], hidden: [], pins: [], folders: [] });
		if (new Headers(init?.headers).get("x-task-principal") !== "owner")
			return json({}, 403);
		if (init?.method === "POST") {
			const item = { path, body: JSON.parse(String(init.body)) };
			posts.push(item);
			return post(item);
		}
		if (path === "api/tasks/status") return json({ cards: [] });
		if (path.startsWith("api/tasks?"))
			return json({ tasks: task ? [task] : [], rules, more: false });
		if (path === root && task && !deny) return json(task);
		if (path.startsWith(`${root}/sessions/one/history?`) && !deny)
			return json({
				session: task?.sessions[0] ?? session,
				messages:
					task?.work?.initial || task?.assignee === "writer"
						? []
						: [
								{
									id: "picked",
									role: "assistant",
									text: raw,
									files: [{ name: "hidden.txt", id: "hidden" }],
								},
							],
			});
		if (/api\/(tasks\/(sources|receivers)|archive\/history)\?/.test(path))
			return json({ entries: [], more: false });
		if (
			(path.startsWith("api/archive/history/") ||
				path.startsWith("api/tasks/sources/")) &&
			!deny
		)
			return json({
				...source,
				...(path.startsWith("api/tasks/") && {
					current: false,
					kind: "thread",
					displayName: "Old thread",
					schedules: [],
				}),
				readOnly: true,
				messages: [
					{
						id: 42,
						room: source.room,
						kind: "agent",
						agent: "writer",
						author: "Author",
						at: now,
						text: raw,
						files: [],
					},
				],
				more: false,
				newer: false,
			});
		return json({}, 404);
	}) as typeof fetch);
	reset = () => fetcher.mockRestore();
	await page.render(<App />);
	await page.act(() => Bun.sleep(25));
}

const fixture = {
	boot,
	button,
	click,
	go,
	edit,
	value,
	documentField,
	rule,
	first,
	speak,
	menu,
	changed,
	draft,
	opened,
	source,
	root,
	json,
	ready,
	get page() {
		return page;
	},
	get posts() {
		return posts;
	},
	set task(next: TaskDetailView | undefined) {
		task = next;
	},
	set deny(next: boolean) {
		deny = next;
	},
	set post(next: typeof post) {
		post = next;
	},
};
export type HandoffFixture = typeof fixture;
handoffRaces(fixture);

for (const width of [390, 1440])
	test(`new task at ${width}: choosing and switching leave no row; first send alone creates, links and sends once`, async () => {
		await boot(undefined, undefined, width);
		await click("New task");
		await speak("Reader");
		await edit(first, "My first message");
		await click("Back to New task");
		await speak("Writer");
		expect(value(first)).toBe("My first message");
		expect(posts).toEqual([]);
		const target = { ...session, agent: "writer" };
		const result = Promise.withResolvers<Response>();
		post = ({ path }) => {
			if (path === "api/tasks") {
				task = draft({
					work: undefined,
					title: "",
					description: "",
					assignee: "writer",
				});
				return json(task);
			}
			if (path === `${root}/sessions`) {
				task = draft({ ...task, version: 2, sessions: [target] });
				return json({ session: target, version: 2 });
			}
			if (path.endsWith("/stop")) return json({ stopped: true });
			return result.promise;
		};
		const send = button("Send") ?? null;
		await page.click(send);
		await page.click(send);
		expect(posts).toEqual([
			{ path: "api/tasks", body: { requestId: made, assignee: "writer" } },
			{ path: `${root}/sessions`, body: { version: 1, assignmentVersion: 1 } },
			{
				path: `${root}/sessions/one/send`,
				body: {
					version: 2,
					assignmentVersion: 1,
					text: "My first message",
					requestId: expect.any(String),
				},
			},
		]);
		await click("Stop");
		expect(posts.at(-1)?.body).toEqual({
			assignmentVersion: 1,
			requestId: posts[2]?.body.requestId,
		});
		await page.act(() =>
			result.resolve(
				json({ session: target, version: 2, status: "stopped", unsaved: true }),
			),
		);
		expect(posts).toHaveLength(4);
		expect(value(first)).toBe("My first message");
	});

test("a saved unassigned handoff stays asleep through assignment, confirmation uses only the saved revision", async () => {
	await boot();
	await click("New task");
	await click("Write a handoff first");
	await edit(documentField, "  Only **this**.\n");
	post = ({ path, body }) => {
		if (path === "api/tasks") {
			task = draft({
				title: "",
				assignee: null,
				description: String(body.description),
			});
			return json(task);
		}
		if (path === root) {
			const { change } = body as unknown as TaskUpdateInput;
			if (change.kind === "assign") {
				task = draft({
					...task,
					version: 2,
					assignmentVersion: 2,
					assignee: change.agent,
				});
				return json(task);
			}
		}
		return json({}, 409);
	};
	await click("Save draft");
	expect(posts).toEqual([
		{
			path: "api/tasks",
			body: {
				requestId: made,
				title: "",
				description: "  Only **this**.\n",
				assignee: null,
				work: {},
			},
		},
	]);
	expect(button("Start")?.disabled).toBe(true);
	expect(!!get(first)).toBe(false);
	await edit(rule, "writer");
	await click("Save draft");
	expect(posts.slice(1)).toEqual([
		{
			path: root,
			body: { version: 1, change: { kind: "assign", agent: "writer" } },
		},
	]);
	await go();
	await go("task:entry");
	expect(value(documentField)).toBe("  Only **this**.\n");
	const start = button("Start") ?? null;
	await page.click(start);
	await page.click(start);
	expect(posts[2]).toEqual({
		path: `${root}/start`,
		body: { version: 2, assignmentVersion: 2, requestId: expect.any(String) },
	});
});

test("the in-flight draft is stoppable by its own receipt, even if it stops before storing history; no replay or initial new session", async () => {
	await boot("task:entry", draft());
	const result = Promise.withResolvers<Response>();
	post = ({ path }) =>
		path.endsWith("/stop") ? json({ stopped: true }) : result.promise;
	const start = button("Start") ?? null;
	await page.click(start);
	await page.click(start);
	expect(posts).toHaveLength(1);
	task = opened();
	await changed();
	await click("Stop");
	expect(posts[1]).toEqual({
		path: `${root}/sessions/one/stop`,
		body: { requestId: posts[0]?.body.requestId, assignmentVersion: 1 },
	});
	await page.act(() =>
		result.resolve(json({ session, version: 2, status: "stopped" })),
	);
	expect(!!button("Start")).toBe(false);
	expect(!!button("New conversation")).toBe(false);
	expect(get(log)?.textContent).toContain("Keep exactly this.");
	task = draft({
		...opened(),
		version: 3,
		assignmentVersion: 3,
		assignee: "writer",
	});
	await changed();
	await go("task:entry");
	expect(button("Start")).toBeDefined();
	expect(get(first)).not.toBeNull();
	expect(posts).toHaveLength(2);
});

test("a 409 on saving edits never starts the new assignment or discards local copy; denial drops it", async () => {
	await boot("task:entry", draft());
	await edit(documentField, "Private edit");
	post = () => {
		task = draft({
			version: 4,
			assignmentVersion: 4,
			description: "Other tab",
			assignee: "writer",
		});
		return json({}, 409);
	};
	await click("Start");
	expect(posts).toEqual([
		{
			path: root,
			body: {
				version: 1,
				change: { kind: "edit", title: "A brief", description: "Private edit" },
			},
		},
	]);
	expect(value(documentField)).toBe("Other tab");
	expect(value(rule)).toBe("writer");
	expect(page.container.textContent).toContain("Private edit");
	deny = true;
	await changed();
	expect(!!get(documentField)).toBe(false);
	expect(page.container.textContent).not.toContain("Private edit");
	deny = false;
	await changed();
	expect(page.container.textContent).not.toContain("Private edit");
	expect(posts).toHaveLength(1);
});

for (const kind of ["archive", "room", "task"] as const)
	test(`${kind}: select a raw Markdown substring; editing affects only the document, never the proof or parent`, async () => {
		const link =
			kind === "task"
				? { kind, taskId: "entry", conversationId: "one" }
				: { ...source, kind };
		await boot(
			link.kind === "task" ? "one" : segmentKey(link, 42),
			kind === "task"
				? draft({ work: undefined, sessions: [session] })
				: undefined,
		);
		await menu("Select original text");
		const node = get(".branch-raw")?.firstChild;
		if (!node) throw new Error("No selectable Markdown");
		const range = document.createRange();
		range.setStart(node, 6);
		range.setEnd(node, 16);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		await menu("Create branch task");
		expect(value(documentField)).toBe("**chosen**");
		await edit(documentField, "Revised only.");
		await edit(rule, "reader");
		await click("Save branch draft");
		expect(posts).toEqual([
			{
				path: "api/tasks",
				body: {
					requestId: made,
					title: "",
					description: "Revised only.",
					assignee: "reader",
					work: {
						source: link,
						selection: {
							message: kind === "task" ? "picked" : 42,
							text: "**chosen**",
						},
					},
				},
			},
		]);
		expect(value(documentField)).toBe("Revised only.");
	});

test("blank branch on a phone never inherits the source or its attachments, and denial hides the editor and message", async () => {
	await boot(segmentKey(source), undefined, 390);
	await menu("Create branch task");
	expect(value(documentField)).toBe("");
	await edit(documentField, "Local only");
	post = () => {
		deny = true;
		return json({}, 404);
	};
	await click("Save branch draft");
	expect(posts).toEqual([
		{
			path: "api/tasks",
			body: {
				requestId: made,
				title: "",
				description: "Local only",
				assignee: null,
				work: { source },
			},
		},
	]);
	expect(!!get(documentField)).toBe(false);
	expect(page.container.textContent).not.toContain("Local only");
	expect(page.container.textContent).not.toContain("deliver the rest");
});

test("a competing tab already started this draft: reread its one conversation without replaying Start", async () => {
	await boot("task:entry", draft());
	post = () => {
		task = opened();
		return json({}, 409);
	};
	await click("Start");
	expect(posts.map((item) => item.path)).toEqual([`${root}/start`]);
	expect(get(log)?.textContent).toContain("Keep exactly this.");
	expect(!!get(documentField)).toBe(false);
	await changed();
	await page.act(() => ready());
	expect(posts).toHaveLength(1);
});

test("a saved reference is a name in the visible document; a reordered assignment uses the last receipt, never a hidden summary", async () => {
	await boot("task:entry", draft(), 390);
	await click("Add reference");
	await edit(".handoff-chip input", "map.md");
	await edit("textarea[name=delivery]", "A table");
	await edit(rule, "writer");
	const description =
		"Keep exactly this.\n\nReferences\nmap.md\n\nDeliverable\nA table";
	expect(get(".handoff-editor pre")?.textContent).toBe(description);
	post = ({ path, body }) => {
		if (path !== root) return json({}, 409);
		const { change } = body as unknown as TaskUpdateInput;
		if (change.kind === "edit")
			task = draft({ version: 2, description: change.description });
		if (change.kind === "assign")
			task = draft({
				...task,
				version: 3,
				assignmentVersion: 3,
				assignee: change.agent,
			});
		return json(task);
	};
	await click("Save draft");
	expect(posts).toEqual([
		{
			path: root,
			body: {
				version: 1,
				change: { kind: "edit", description, title: "A brief" },
			},
		},
		{
			path: root,
			body: { version: 2, change: { kind: "assign", agent: "writer" } },
		},
	]);
	await go();
	await go("task:entry");
	expect(value(".handoff-chip input")).toBe("map.md");
	expect(value("textarea[name=delivery]")).toBe("A table");
	await click("Start");
	expect(posts[2]).toEqual({
		path: `${root}/start`,
		body: { version: 3, assignmentVersion: 3, requestId: expect.any(String) },
	});
});

test("lost first link leaves the unsent text on its task, not in a new task or a replay", async () => {
	await boot();
	await click("New task");
	await speak("Reader");
	await edit(first, "Hold this");
	const delayed = Promise.withResolvers<Response>();
	post = ({ path }) => {
		if (path === "api/tasks") {
			task = draft({ work: undefined, title: "", description: "" });
			return json(task);
		}
		return delayed.promise;
	};
	await click("Send");
	expect(get(`${log} [data-pending]`)?.textContent).toContain("Hold this");
	expect(button("Sending…")?.disabled).toBe(true);
	await page.act(() => delayed.resolve(json({}, 500)));
	expect(value(first)).toBe("Hold this");
	expect(window.location.pathname).toContain("task%3Aentry");
	await changed();
	expect(posts.map((item) => item.path)).toEqual([
		"api/tasks",
		`${root}/sessions`,
	]);
});

test("a generation change during a save cannot continue into Start; a different owner never inherits the fields", async () => {
	await boot("task:entry", draft());
	await edit(documentField, "Do not cross");
	const late = Promise.withResolvers<Response>();
	post = () => late.promise;
	await click("Start");
	await page.act(() => ready());
	await page.act(() =>
		late.resolve(json(draft({ version: 2, description: "Do not cross" }))),
	);
	expect(posts).toHaveLength(1);
	expect(value(documentField)).toBe("Do not cross");
	await page.act(() => ready("other"));
	expect(!!get(documentField)).toBe(false);
	await page.act(() => ready());
	expect(value(documentField)).toBe("Keep exactly this.");
});
