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
	type StandingView,
	type TaskDetailView,
	type TaskStatusCardView,
	type TaskTodoView,
} from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { hrefFor, navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-12-01T01:00:00Z";
const session = (conversationId: string) => ({
	conversationId,
	taskId: "book",
	agent: "scribe",
	assignmentVersion: 1,
	createdAt: at,
});
const old = session("old"),
	latest = session("latest"),
	next = session("next");
const base: TaskDetailView = {
	id: "book",
	title: "Book reports",
	standing: true,
	version: 8,
	status: "open",
	assignee: "scribe",
	assignmentVersion: 1,
	createdAt: at,
	updatedAt: at,
	description: "Later edit",
	progress: "",
	handoff: "",
	work: { initial: { ...old, version: 1, document: "Original draft" } },
	history: [],
	sessions: [old, latest],
};
const timeZone = "Asia/Taipei";
const once = { kind: "once", date: "2026-12-02", time: "10:00" } as const;
const monthly = {
	kind: "monthly-last-weekday",
	weekday: "fri",
	time: "08:30",
} as const;
const daily = {
	kind: "every",
	everyDays: 1,
	startDate: "2026-12-01",
	time: "18:00",
} as const;
const due = "2026-12-19T10:00:00.000Z";
const confirmation = {
	id: "approved",
	taskId: "book",
	version: 2,
	taskVersion: 5,
	assignmentVersion: 1,
	source: "old",
	document: "Check every new manuscript",
	assignee: "scribe",
	timeZone,
	schedules: [
		once,
		{ kind: "weekly" as const, time: "14:44", weekdays: ["mon" as const] },
		monthly,
		daily,
	],
};
const live: StandingView = {
	settings: confirmation,
	nextRun: due,
	schedules: [
		{ slot: 0, recurrence: once, timeZone, paused: false, nextRun: null },
		{
			slot: 2,
			recurrence: monthly,
			timeZone,
			paused: false,
			nextRun: "2026-12-25T00:30:00.000Z",
		},
		{ slot: 3, recurrence: daily, timeZone, paused: false, nextRun: due },
	],
};
const none: StandingView = {
	...live,
	nextRun: null,
	schedules: live.schedules
		.slice(0, 2)
		.map((s) => ({ ...s, paused: s.slot === 2, nextRun: null })),
};
const item: TaskTodoView = {
	id: "todo",
	title: "Citations",
	createdAt: at,
	createdBy: null,
	version: 1,
	assignmentVersion: 1,
	assignee: "scribe",
	progress: { status: "waiting", who: "Editor", what: "Table 3" },
	dependencies: [],
	unmetDependencies: 0,
	threadId: null,
	result: null,
	completedAt: null,
};
const root = "api/tasks/book",
	standing = `${root}/standing`;
const json = (value: unknown, status = 200) => Response.json(value, { status });
const get = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const button = (label: string, scope = page.container) =>
	[...scope.querySelectorAll("button")].find(
		(b) =>
			b.getAttribute("aria-label") === label || b.textContent.trim() === label,
	);
const click = (name: string) => page.click(button(name) ?? null);
const ready = (principal: string) =>
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
const refresh = () => page.act(() => tapFrame({ type: "changed" }));
const posts: { path: string; body: Record<string, unknown> }[] = [];
const reads: string[] = [];
const events = globalThis.EventSource;
let page: TestPage;
let restore: () => void;
let task: TaskDetailView;
let overview: StandingView;
let cards: TaskStatusCardView[];
let read: (path: string) => Response | Promise<Response> | undefined;
let send: (path: string) => Response | Promise<Response>;
let supported: boolean;
let locale: string | undefined;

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
beforeEach(() => {
	posts.length = reads.length = 0;
	task = base;
	overview = live;
	cards = [];
	supported = true;
	locale = undefined;
	read = () => undefined;
	send = () => json({}, 409);
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = new URL(String(input), "http://localhost/").pathname.slice(1);
		if (path === "api/config")
			return json({
				title: "Work",
				locale,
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
						key: "app:agent.guide",
						name: "guide",
						displayName: "Guide",
						home: true,
						coordinator: true,
						kind: "agent",
						mode: { yolo: false, longRunning: false },
					},
				],
				hidden: [],
				pins: [],
				folders: [],
			});
		if (path === "api/workspace") return json({ roots: [] });
		if (new Headers(init?.headers).get("x-task-principal") !== "owner")
			return json({}, 403);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			return send(path);
		}
		reads.push(path);
		const custom = read(path);
		if (custom) return custom;
		const detail = { ...task, nextRun: overview.nextRun };
		if (path === "api/tasks")
			return json({
				tasks: [detail],
				rules: [{ name: "scribe", displayName: "Scribe" }],
				more: false,
				campaigns: true,
				todos: true,
				...(supported && { standing: true }),
			});
		if (path === "api/tasks/status") return json({ cards });
		if (path === root) return json(detail);
		if (path === standing) return json(overview);
		if (path === `${root}/todos`)
			return json({ todos: [item], more: false, total: 1 });
		if (path === `${root}/completed-todos`)
			return json({ todos: [], more: false, total: 0 });
		if (path === `${root}/campaign-history`)
			return json({ campaigns: [], more: false, total: 1, matches: 1 });
		for (const link of task.sessions) {
			if (path === `${root}/sessions/${link.conversationId}/history`)
				return json({
					session: link,
					messages: [
						{
							id: "msg",
							turnId: "turn",
							role: "assistant",
							text: `Chat ${link.conversationId}`,
							at,
							files: [],
						},
					],
				});
			if (path === `${root}/campaign-history/${link.conversationId}`)
				return json({
					...link,
					startedAt: at,
					number: 2,
					total: 2,
					closed: false,
					closing: null,
					preview: "",
				});
		}
		return json({ entries: [], more: false });
	}) as typeof fetch);
	restore = () => mock.mockRestore();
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
async function boot(width = 1440, key = "task:book") {
	viewport(width);
	ready("owner");
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(key)}`,
	);
	await page.render(<App />);
	await page.act(() => Bun.sleep(20));
}

test("desktop: a standing branch is a single top-level row; opening it reads live slots and the confirmed brief, never the last chat", async () => {
	await boot(1440, "old");
	expect(page.container.textContent).toContain("Chat old");
	const row = get(".work-index .task-row");
	expect(row?.closest("section")?.querySelector("h2")?.textContent).toContain(
		"Standing tasks",
	);
	expect(page.container.querySelectorAll(".work-index .task-row")).toHaveLength(
		1,
	);
	reads.length = 0;
	await page.click(row);
	const text = get(".standing-overview")?.textContent;
	expect(text).toContain(confirmation.document);
	expect(text).not.toContain(base.description);
	expect(text).toContain("Once on 2026-12-02 at 10:00");
	expect(text).toContain("Last Fri of every month at 08:30");
	expect(text).toContain("Every day at 18:00");
	expect(text).not.toContain("14:44");
	expect(text).toContain(timeZone);
	expect(get(`time[datetime="${due}"]`)?.textContent).toContain("18:00");
	expect(text).toContain("Citations");
	expect(text).toContain("Table 3");
	expect(button("Campaigns")?.textContent).toContain("1");
	expect(button("Start a campaign")).toBeDefined();
	expect(reads.some((path) => path.endsWith("/history"))).toBe(false);
	await click("Campaigns");
	expect(get(".campaign-list")).toBeTruthy();
	await click("Task overview");
	expect(get(".standing-overview")).toBeTruthy();
	await click("Completed");
	expect(window.location.pathname).toContain("completed-todos");
	expect(posts).toEqual([]);
});

test("phone: no next run retains progress, offers manual continuation and Files returns to overview", async () => {
	overview = none;
	await boot(390);
	expect(get("[data-phone] .standing-overview")?.textContent).toContain(
		"No next run",
	);
	expect(get(".todo-board")?.textContent).toContain("Scribe");
	expect(button("Manage schedules")).toBeDefined();
	expect(button("Continue manually")).toBeDefined();
	expect(get(".work-index")).toBeNull();
	await page.act(() => navigate("workspace"));
	await page.act(() => Bun.sleep(20));
	expect(get(".topbar .work-back")?.getAttribute("href")).toBe(
		hrefFor("tasks", "task:book"),
	);
	await page.act(() => navigate("tasks", "task:book"));
	await click("Back to task board");
	expect(get(".work-index .task-row")?.textContent).toContain("No next run");
	await page.click(get(".work-index .task-row"));
	expect(get(".standing-overview")).toBeTruthy();
	expect(posts).toEqual([]);
});

test("pause and remove use the sparse slot, confirmation and current version; refresh the schedule even when the task version stays put", async () => {
	await boot();
	await click("Manage schedules");
	const slot = () => get('[data-slot="3"]');
	const pending = Promise.withResolvers<Response>();
	send = () => pending.promise;
	const pause = button("Pause", slot() ?? undefined);
	await page.click(pause ?? null);
	await page.click(pause ?? null);
	expect(posts).toEqual([
		{
			path: `${standing}/schedules/3/pause`,
			body: { id: confirmation.id, taskVersion: 8 },
		},
	]);
	overview = {
		...none,
		schedules: live.schedules.map((s) => ({
			...s,
			nextRun: null,
			paused: s.slot !== 0,
		})),
	};
	await page.act(() => pending.resolve(json({ slot: 3, action: "pause" })));
	expect(slot()?.textContent).toContain("Paused");
	expect(get(".work-index .task-row")?.textContent).toContain("No next run");
	if (!button("Remove", slot() ?? undefined)) await click("Manage schedules");
	send = () => {
		overview = none;
		return json({ slot: 3, action: "remove" });
	};
	await page.click(button("Remove", slot() ?? undefined) ?? null);
	expect(posts[1]).toEqual({
		path: `${standing}/schedules/3/remove`,
		body: { id: confirmation.id, taskVersion: 8 },
	});
	expect(slot()).toBeNull();
	expect(get('[data-slot="2"]')).toBeTruthy();
	expect(get(".todo-board")?.textContent).toContain("Citations");
	expect(posts).toHaveLength(2);
});

test("only an explicit repeat starts one fresh campaign; a lost response never replays", async () => {
	overview = { ...none, schedules: [] };
	await boot(390);
	const pending = Promise.withResolvers<Response>();
	send = () => pending.promise;
	const start = button("Continue manually");
	await page.click(start ?? null);
	await page.click(start ?? null);
	expect(posts).toEqual([
		{
			path: `${standing}/start`,
			body: { version: 8, assignmentVersion: 1, requestId: expect.any(String) },
		},
	]);
	await page.act(() => pending.reject(new Error("lost response")));
	await refresh();
	expect(posts).toHaveLength(1);
	expect(get("[role=alert]")).toBeTruthy();
});

test("the repeat opens only the receipt's new session, not the newest row", async () => {
	await boot();
	send = () => {
		task = { ...base, version: 9, sessions: [old, latest, next] };
		return json({ version: 9, status: "answered", session: next });
	};
	await click("Start a campaign");
	expect(get(".campaign-thread")?.textContent).toContain("Chat next");
	expect(posts).toHaveLength(1);
});

for (const prepared of [false, true]) {
	test(`a reassigned standing ${prepared ? "prepared link" : "conversation"} leaves new handoffs to the overview`, async () => {
		const first = { ...old, agent: "scout" };
		const current = { ...latest, assignmentVersion: 6 };
		task = {
			...base,
			assignmentVersion: 6,
			work: { initial: { ...first, version: 1, document: "First" } },
			sessions: [first, current],
		};
		overview = { ...none, settings: { ...confirmation, assignmentVersion: 6 } };
		if (prepared)
			read = (path) =>
				path === `${root}/sessions/latest/history`
					? json({ session: current, messages: [] })
					: undefined;
		await boot();
		await click("Conversation 2");
		expect(window.location.pathname).toBe("/app/tasks/latest");
		expect(get(".task-history")?.textContent).toContain(
			prepared ? "No messages yet." : "Chat latest",
		);
		expect(get(".task-detail textarea")).toBeTruthy();
		expect(!!button(prepared ? "Start knight" : "New conversation")).toBe(
			false,
		);
		expect(posts).toEqual([]);
		await click("Task overview");
		await click("Continue manually");
		expect(posts).toEqual([
			{
				path: `${standing}/start`,
				body: {
					version: 8,
					assignmentVersion: 6,
					requestId: expect.any(String),
				},
			},
		]);
	});
}

test("returning to the same assignee cannot repeat a prior confirmation", async () => {
	task = { ...base, assignmentVersion: 3 };
	await boot();
	expect(!!button("Start a campaign")).toBe(false);
	expect(page.container.textContent).toContain(
		"The assignment changed after confirmation.",
	);
	expect(posts).toEqual([]);
});

test("a second tab rereads unchanged revisions on a status hint", async () => {
	await boot();
	expect(get(`time[datetime="${due}"]`)).toBeTruthy();
	overview = none;
	await page.act(() => tapFrame({ type: "task_status_changed" }));
	expect(get(`time[datetime="${due}"]`)).toBeNull();
	expect(button("Continue manually")).toBeDefined();
	expect(posts).toEqual([]);
});

test("a first manual handoff goes to the editable draft without starting or allocating", async () => {
	task = { ...base, assignmentVersion: 3, work: {}, sessions: [] };
	overview = none;
	await boot();
	await click("Continue manually");
	expect(get(".handoff-editor")).toBeTruthy();
	expect(button("Start")).toBeDefined();
	expect(posts).toEqual([]);
});

for (const [label, view] of [
	["Start a campaign", live],
	["Continue manually", none],
] as const) {
	test(`${label} needs a nonblank handoff only for ordinary manual starts`, async () => {
		overview = view;
		task = {
			...base,
			work: undefined,
			title: "",
			description: " \n",
			handoff: "",
		};
		await boot();
		expect(!!button(label)).toBe(false);
		expect(button("Manage schedules")).toBeDefined();
		task = { ...task, version: 9, handoff: "Review references" };
		await refresh();
		expect(button(label)?.disabled).toBe(false);
		task = { ...task, version: 10, handoff: "", work: base.work };
		await refresh();
		expect(button(label)?.disabled).toBe(false);
		task = { ...task, version: 11, work: {}, sessions: [] };
		await refresh();
		await click(label);
		expect(get(".handoff-editor")).toBeTruthy();
		expect(button("Start")?.disabled).toBe(true);
		expect(posts).toEqual([]);
	});
}

test("a confirmed non-draft uses its own fresh link, not a repeat or an old chat", async () => {
	task = {
		...base,
		assignmentVersion: 3,
		work: undefined,
		description: confirmation.document,
	};
	const next = { ...session("next"), assignmentVersion: 3 };
	await boot();
	send = (path) => {
		task = { ...task, version: 9, sessions: [old, latest, next] };
		return json({
			version: 9,
			session: next,
			...(path.endsWith("/start") && { status: "answered" }),
		});
	};
	await click("Start a campaign");
	expect(posts.map((p) => p.path)).toEqual([
		`${root}/sessions`,
		`${root}/sessions/next/start`,
	]);
});

test("a changed revision cancels pending gestures and a denied read clears private data and controls", async () => {
	await boot();
	await click("Manage schedules");
	const stale = [button("Start a campaign"), button("Pause")];
	expect(stale.every(Boolean)).toBe(true);
	task = { ...base, version: 9 };
	await refresh();
	for (const node of stale) {
		expect(node?.isConnected).toBe(false);
		await page.click(node ?? null);
	}
	read = (path) => (path === standing ? json({}, 404) : undefined);
	await refresh();
	expect(page.container.textContent).not.toContain(confirmation.document);
	expect(button("Start a campaign")).toBeUndefined();
	expect(posts).toEqual([]);
});

test("a delayed read cannot cross login or a different authorized task", async () => {
	const pending = Promise.withResolvers<Response>();
	read = (path) => (path === standing ? pending.promise : undefined);
	await boot();
	expect(reads).toContain(standing);
	await page.act(() => ready("other"));
	await page.act(() => pending.resolve(json(live)));
	expect(page.container.textContent).not.toContain(confirmation.document);
	expect(button("Start a campaign")).toBeUndefined();
	expect(posts).toEqual([]);
});

const manualHint = "Review the handoff before the first manual start.";
for (const language of ["en", "zh-TW"]) {
	test(`${language}: after a scheduled outing only the first manual start is pending`, async () => {
		locale = language;
		task = { ...base, work: {}, sessions: [old] };
		overview = {
			...live,
			schedules: live.schedules.map((s) =>
				s.slot === 0 ? { ...s, campaignNumber: 1 } : s,
			),
		};
		await boot();
		const ran = "Ran · Campaign {number}";
		expect(get('[data-slot="0"]')?.textContent).toContain(
			(language === "en" ? ran : (ZH_TW[ran] ?? ran)).replace("{number}", "1"),
		);
		expect(get(".standing-footer small")?.textContent).toBe(
			language === "en" ? manualHint : ZH_TW[manualHint],
		);
		expect(posts).toEqual([]);
	});
}

for (const entry of ["status card", "overview"])
	test(`a scheduled outing before manual start opens its exact chat and Stop from the ${entry}`, async () => {
		task = { ...base, work: {} };
		cards = [old, latest].map((link, i) =>
			partial<TaskStatusCardView>({
				...link,
				status: "running",
				requestId: `run-${link.conversationId}`,
				revision: 1,
				placement: i + 1,
				placedAt: at,
				readOnly: false,
			}),
		);
		if (entry === "status card") await boot(390, old.conversationId);
		else {
			await boot();
			await page.click(get(".standing-chats summary"));
			await click("Conversation 1");
		}
		expect(window.location.pathname).toBe("/app/tasks/old");
		expect(reads).toContain(`${root}/sessions/old/history`);
		expect(button("Start")?.textContent).toBeUndefined();
		expect(get(".task-history")?.textContent).toContain("Chat old");
		expect(page.container.textContent).not.toContain("Chat latest");
		expect(posts).toEqual([]);
		send = () => json({ stopped: true });
		await click("Stop");
		expect(posts).toEqual([
			{
				path: `${root}/sessions/old/stop`,
				body: { assignmentVersion: 1, requestId: "run-old" },
			},
		]);
		await click("Task overview");
		await click("Start a campaign");
		expect(get(".handoff-editor")).toBeTruthy();
		expect(button("Start")).toBeDefined();
		expect(posts).toHaveLength(1);
	});

test("Stop is tied to the exact active request, not the latest session or a successor at the same URL", async () => {
	const running = partial<TaskStatusCardView>({
		...old,
		status: "running",
		requestId: "first",
		revision: 1,
		placement: 1,
		placedAt: at,
		readOnly: false,
	});
	cards = [running];
	await boot();
	const stop = button("Stop");
	expect(stop).toBeDefined();
	cards = [{ ...running, requestId: "second", revision: 2 }];
	await page.act(() => tapFrame({ type: "task_status_changed" }));
	expect(stop?.isConnected).toBe(false);
	await page.click(stop ?? null);
	expect(posts).toEqual([]);
	send = () => json({ stopped: true });
	await click("Stop");
	expect(posts).toEqual([
		{
			path: `${root}/sessions/old/stop`,
			body: { assignmentVersion: 1, requestId: "second" },
		},
	]);
});

test("a host without the standing capability keeps the board and exact bookmarks without probing", async () => {
	supported = false;
	await boot();
	expect(get(".todo-board")?.textContent).toContain("Citations");
	expect(reads).not.toContain(standing);
	expect(button("Manage schedules")).toBeUndefined();
});
