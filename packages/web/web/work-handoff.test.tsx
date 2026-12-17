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
const first = ".task-composer textarea";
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
				session,
				messages: task?.work?.initial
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

for (const width of [390, 1440])
	test(`new task at ${width}: choosing and switching leave no row; first send alone creates, links and sends once`, async () => {
		await boot(undefined, undefined, width);
		await click("New task");
		expect(page.container.textContent).toContain("Start a conversation");
		await click("Reader");
		await edit(first, "My first message");
		await click("Change template");
		await click("Writer");
		expect(value(first)).toBe("My first message");
		expect(posts).toEqual([]);
		const target = { ...session, agent: "writer" };
		const result = Promise.withResolvers<Response>();
		post = ({ path }) => {
			if (path === "api/tasks")
				return json(
					(task = draft({
						work: undefined,
						title: "",
						description: "",
						assignee: "writer",
					})),
				);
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
			{ path: "api/tasks", body: { assignee: "writer" } },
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
	});

test("a saved unassigned handoff stays asleep through assignment, confirmation uses only the saved revision", async () => {
	await boot();
	await click("New task");
	await click("Write a handoff first");
	await edit(documentField, "  Only **this**.\n");
	post = ({ path, body }) => {
		if (path === "api/tasks")
			return json(
				(task = draft({
					title: "",
					assignee: null,
					description: String(body.description),
				})),
			);
		if (path === root) {
			const { change } = body as unknown as TaskUpdateInput;
			if (change.kind === "assign")
				return json(
					(task = draft({
						...task,
						version: 2,
						assignmentVersion: 2,
						assignee: change.agent,
					})),
				);
		}
		return json({}, 409);
	};
	await click("Save draft");
	expect(posts).toEqual([
		{
			path: "api/tasks",
			body: {
				title: "",
				description: "  Only **this**.\n",
				assignee: null,
				work: {},
			},
		},
	]);
	expect(button("Start")?.disabled).toBe(true);
	expect(get(first)).toBeNull();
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
	expect(button("Start knight")).toBeUndefined();
	expect(button("New conversation")).toBeUndefined();
	expect(get(".task-history")?.textContent).toContain("Keep exactly this.");
	task = draft({
		...opened(),
		version: 3,
		assignmentVersion: 3,
		assignee: "writer",
	});
	await changed();
	await go("task:entry");
	expect(button("Start knight")).toBeDefined();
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
	expect(get(documentField)).toBeNull();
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
		await click("Select original text");
		const node = get(".branch-raw")?.firstChild;
		if (!node) throw new Error("No selectable Markdown");
		const range = document.createRange();
		range.setStart(node, 6);
		range.setEnd(node, 16);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		await click("Create branch task");
		expect(value(documentField)).toBe("**chosen**");
		await edit(documentField, "Revised only.");
		await edit(rule, "reader");
		await click("Save branch draft");
		expect(posts).toEqual([
			{
				path: "api/tasks",
				body: {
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
	await click("Create branch task");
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
				title: "",
				description: "Local only",
				assignee: null,
				work: { source },
			},
		},
	]);
	expect(get(documentField)).toBeNull();
	expect(page.container.textContent).not.toContain("Local only");
	expect(page.container.textContent).not.toContain("deliver the rest");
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
	expect(get(documentField)).toBeNull();
	await page.act(() => ready());
	expect(value(documentField)).toBe("Keep exactly this.");
});
