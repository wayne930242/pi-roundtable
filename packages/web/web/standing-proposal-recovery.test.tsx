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
	type StandingRequestView,
	type TaskDetailView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-10-12T01:00:00Z";
const sessions = ["first", "second"].map((conversationId) => ({
	conversationId,
	taskId: "audit",
	assignmentVersion: 1,
	agent: "scribe",
	createdAt: at,
}));
const base: TaskDetailView = {
	id: "audit",
	version: 4,
	assignee: "scribe",
	assignmentVersion: 1,
	status: "open",
	title: "Check drafts",
	description: "Original audit",
	progress: "",
	handoff: "",
	createdAt: at,
	updatedAt: at,
	history: [],
	sessions,
	standingPending: true,
};
const pending: StandingRequestView = {
	id: "proposal",
	taskId: base.id,
	conversationId: "second",
	agent: "scribe",
	reason: "Repeated checks",
	suggestedSchedule: "Last Friday",
	futureWork: "Check every new draft",
	createdAt: at,
	status: "pending",
	version: 1,
	decidedAt: null,
};
const reviewed: StandingRequestView = {
	...pending,
	version: 2,
	review: {
		agent: "guide",
		taskVersion: 4,
		duplicateCheck: "No other audit",
		document: "Check each issue",
	},
};
const owner: StandingRequestView = {
	...pending,
	agent: null,
	conversationId: null,
	reason: null,
	suggestedSchedule: null,
	futureWork: null,
};
const root = "api/tasks/audit";
const list = `${root}/standing/requests`;
const exact = `${list}/proposal`;
const confirm = "Confirm standing task";
const decline = "Keep as a regular task";
const check = "Check decision";
const request = "Request standing task";
const review = "Review and confirm";
const json = (body: unknown, status = 200) => Response.json(body, { status });
const get = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const button = (name: string) =>
	[...page.container.querySelectorAll("button")].find(
		(el) => (el.getAttribute("aria-label") ?? el.textContent.trim()) === name,
	);
const click = (name: string) => page.click(button(name) ?? null);
const twice = (name: string) =>
	page.act(() => {
		const target = button(name);
		if (!target) throw new Error(`Missing ${name}`);
		target.click();
		target.click();
	});
async function fill(name: string, value: string) {
	const el = get(`[name="standing-${name}"]`);
	if (!el) throw new Error(name);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set?.call(el, value);
		el.dispatchEvent(
			new Event(el.tagName === "SELECT" ? "change" : "input", {
				bubbles: true,
			}),
		);
	});
}
const choose = (cid: string) =>
	page.click(get(`input[type=radio][value="${cid}"]`));
const refresh = () => page.act(() => tapFrame({ type: "changed" }));
const thread = (cid: string) => `campaigns:audit:${cid}`;
const scroll = () => get(".campaign-thread .task-content");
const index = () => get(".task-index .task-state")?.textContent;
const events = globalThis.EventSource;
let page: TestPage;
let task: TaskDetailView;
let proposal: StandingRequestView | undefined;
let closed: Set<string>;
let legacyNavigation: boolean;
let restore: () => void;
let height: PropertyDescriptor | undefined;
let override: (
	path: string,
	query: URLSearchParams,
) => Response | Promise<Response> | undefined;
let submit: () => Response;
const posts: { path: string; body: Record<string, unknown> }[] = [];
const reads: string[] = [];
function expectOneRetry() {
	expect(posts).toHaveLength(2);
	expect(posts[1]).toEqual(posts[0]);
}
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
	height = Object.getOwnPropertyDescriptor(
		HTMLElement.prototype,
		"scrollHeight",
	);
	Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
		configurable: true,
		get() {
			return this.matches(".campaign-thread .task-content") ? 900 : 0;
		},
	});
	setConnection(
		partial<AppConnection>({
			send: () => true,
			focus: (room) => store.dispatch({ type: "focused", room }),
		}),
	);
});
beforeEach(() => {
	task = base;
	proposal = reviewed;
	closed = new Set();
	legacyNavigation = false;
	posts.length = reads.length = 0;
	override = () => undefined;
	submit = () => {
		throw new Error("No receipt");
	};
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: "owner",
		name: "owner",
		uploads: { perMessage: 3, maxBytes: 100 },
	});
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname.slice(1);
		if (path === "api/config")
			return json({
				title: "Work",
				timeZone: "Asia/Taipei",
				mountPath: "/app",
				panes: ["rooms"],
				tier: "owner",
				app: {
					protocol: "test",
					surface: "app",
					home: "chats",
					taskWorkspace: true,
					openCoordinator: true,
					legacyNavigation,
				},
			});
		if (path === "api/rooms")
			return json({
				rooms: [
					{
						key: "app:agent.guide",
						name: "guide",
						kind: "agent",
						displayName: "Coordinator",
						home: true,
						coordinator: true,
						mode: { yolo: false, longRunning: false },
					},
				],
				hidden: [],
				pins: [],
				folders: [],
			});
		if (new Headers(init?.headers).get("x-task-principal") !== "owner")
			return json({}, 403);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			return submit();
		}
		reads.push(path);
		const custom = override(path, url.searchParams);
		if (custom) return custom;
		if (path === "api/tasks")
			return json({
				tasks: [task],
				more: false,
				campaigns: true,
				todos: true,
				standing: true,
				rules: [
					{ name: "scribe", displayName: "The Writer" },
					{ name: "guide", displayName: "Coordinator" },
				],
			});
		if (path === "api/tasks/status") return json({ cards: [] });
		if (path === root) return json(task);
		if (path === list)
			return json({ requests: proposal ? [proposal] : [], more: false });
		if (path === exact) return proposal ? json(proposal) : json({}, 404);
		const rows = task.sessions.map((link, i) => ({
			...link,
			number: i + 1,
			closed: closed.has(link.conversationId),
			startedAt: at,
			title: task.title,
			preview: "",
		}));
		if (path === `${root}/campaign-history`)
			return json({
				campaigns: rows,
				total: rows.length,
				matches: rows.length,
				more: false,
			});
		for (const row of rows) {
			const cid = row.conversationId;
			if (path === `${root}/campaign-history/${cid}`)
				return json({ ...row, total: rows.length, closing: null });
			if (path === `${root}/sessions/${cid}/history`)
				return json({
					session: row,
					messages: [
						{
							id: "message",
							turnId: "turn",
							role: "assistant",
							text: `Latest in ${cid}`,
							at,
							files: [],
						},
					],
				});
			if (path === `${root}/campaigns/${cid}/todos`)
				return json({ todos: [], total: 0, more: false });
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
	if (height)
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", height);
	else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
	await releaseDom();
	Reflect.set(globalThis, "EventSource", events);
});
async function boot(key = "task:audit", width = 1440) {
	viewport(width);
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(key)}`,
	);
	await page.render(<App />);
	await page.act(() => Bun.sleep(20));
	expect(page.container.textContent).toContain(task.title);
}
async function edit() {
	await click(review);
	await fill("document", "Reviewed duties");
	await fill("kind", "monthly-last-weekday");
	await fill("weekday", "fri");
	await fill("time", "16:00");
	await choose("first");
}
for (const [assignee, assignmentVersion, current] of [
	["scribe", 1, true],
	["guide", 2, false],
	["scribe", 3, false],
] as const) {
	test(`owner sees origin work but only the current assignment can continue: ${assignee} v${assignmentVersion}`, async () => {
		task = { ...base, assignee, assignmentVersion };
		override = (path, query) => {
			if (!path.endsWith("/second/todos")) return;
			if ((query.get("history") === "1") === current) return;
			return json({
				todos: [
					{
						id: "open",
						title: "Origin work",
						progress: { status: "pending" },
						assignee: "scribe",
						result: null,
						completedAt: null,
					},
				],
				total: 1,
				more: false,
			});
		};
		await boot();
		expect(get(".standing-origin")?.textContent).toContain("Origin work");
		expect(button(review)).toBeDefined();
		expect(
			page.container.textContent.includes(
				"The requesting campaign can continue work",
			),
		).toBe(current);
	});
}

test("a prior assignment counts and previews only unfinished history across pages", async () => {
	task = { ...base, assignmentVersion: 3 };
	const item = {
		id: "open",
		title: "Prior work",
		progress: { status: "pending" },
		assignee: "scribe",
		result: null,
		completedAt: null,
	};
	override = (path, query) => {
		if (!path.endsWith("/first/todos") || query.get("history") !== "1") return;
		return json(
			query.get("cursor") === "next & page"
				? { todos: [item], total: 2, more: false }
				: {
						todos: [
							{
								...item,
								id: "done",
								title: "Already finished",
								result: "OK",
								completedAt: at,
							},
						],
						total: 2,
						more: true,
						cursor: "next & page",
					},
		);
	};
	await boot();
	await edit();
	expect(get(".standing-choices")?.textContent).toContain("1 unfinished");
	expect(get(".standing-preview")?.textContent).toContain("Prior work");
	expect(page.container.textContent).not.toContain("Already finished");
	await click(confirm);
	expect(posts[0]?.body.source).toBe("first");
});
test("another campaign’s request does not open this thread at its oldest message", async () => {
	await boot(thread("first"));
	expect(get(".standing-request")).toBeNull();
	expect(scroll()?.textContent).toContain("Latest in first");
	expect(scroll()?.scrollTop).toBe(900);
});
for (const row of [reviewed, owner])
	test(`a late visible request (${row.conversationId ?? "unbound"}) starts at the top but never replaces a saved position`, async () => {
		const delayed = Promise.withResolvers<Response>();
		override = (path) => (path === list ? delayed.promise : undefined);
		await boot(thread("second"));
		await page.act(() =>
			delayed.resolve(json({ requests: [row], more: false })),
		);
		expect(get(".standing-request")).toBeTruthy();
		const box = scroll();
		if (!box) throw new Error("No campaign");
		expect(box.scrollTop).toBe(0);
		box.scrollTop = 234;
		await page.act(() => void box.dispatchEvent(new Event("scroll")));
		proposal = row;
		override = () => undefined;
		await page.act(() => navigate("tasks", thread("first")));
		await page.act(() => navigate("tasks", thread("second")));
		expect(scroll()?.scrollTop).toBe(234);
	});
test("a matching request, not a stale summary bit, is what opens a thread at the top", async () => {
	task = { ...base, standingPending: undefined };
	await boot(thread("second"));
	expect(get(".standing-request")).toBeTruthy();
	expect(scroll()?.scrollTop).toBe(0);
});
test("an unstarted handoff still says Not started with standing requests enabled", async () => {
	task = { ...base, work: {}, sessions: [], standingPending: undefined };
	proposal = undefined;
	await boot();
	expect(!!get(".handoff-editor")).toBe(true);
	expect(get(".page-lead small")?.textContent).toContain("Not started");
	await click("Task actions");
	expect(button(request)).toBeDefined();
});
test("the board distinguishes awaiting a coordinator from ready for the owner and never guesses on an unavailable read", async () => {
	proposal = pending;
	legacyNavigation = true;
	await boot();
	expect(index()).toContain("Awaiting review");
	proposal = reviewed;
	await refresh();
	expect(index()).toContain("Your decision");
	override = (path) => (path === list ? json({}, 503) : undefined);
	await refresh();
	expect(index()).toBe("Standing request pending");
});
test("the stale draft warning names the current knight, not the internal rule", async () => {
	task = { ...base, version: 5 };
	await boot();
	await click(review);
	const alert = get(".standing-editor [role=alert]");
	expect(alert?.textContent).toContain("The Writer");
	expect(alert?.textContent).not.toContain("scribe");
});
for (const width of [390, 1440])
	test(`${width}: only open campaigns are named and no source is inferred from recency`, async () => {
		await boot(thread("second"), width);
		expect(get(".standing-proposals")?.textContent).toContain(
			"Campaign 1 is also open",
		);
		// Its accessible name is its label, by which `button` finds it.
		expect(button(decline)?.textContent).toContain(decline);
		await click(review);
		const editor = get(".standing-editor");
		expect(editor?.textContent).toContain(
			"No campaign is selected automatically",
		);
		expect(editor?.textContent).toContain("Campaign 1, Campaign 2");
		expect(editor?.textContent).toContain("original instructions");
		expect(get("input[type=radio]:checked")).toBeNull();
		await choose("second");
		expect(editor?.textContent).toContain("Campaign 1 keeps its own list");
		await choose("first");
		expect(editor?.textContent).toContain("Campaign 2 keeps its own list");
		expect(editor?.textContent).not.toContain("Campaign 1 keeps its own list");
		expect(posts).toHaveLength(0);
	});
for (const key of ["second", "task:audit"])
	test(`an exact closing from a proposal retires ordinary sends before history on ${key}`, async () => {
		await boot(key);
		expect(get(".standing-request")).toBeTruthy();
		const el = get(".task-detail textarea");
		if (!el) throw new Error("Missing composer");
		await page.act(() => {
			Object.getOwnPropertyDescriptor(
				Object.getPrototypeOf(el),
				"value",
			)?.set?.call(el, "Keep this draft");
			el.dispatchEvent(new Event("input", { bubbles: true }));
		});
		const stale = button("Send");
		if (!stale) throw new Error("Missing send");
		const link = sessions[1];
		const receipt = {
			...link,
			closed: true,
			number: 2,
			total: 2,
			preview: "Done",
			title: task.title,
			startedAt: at,
			closing: {
				...link,
				closedAt: at,
				result: "Done",
				evidence: "OK",
				unfinished: [],
			},
		};
		const lag = Promise.withResolvers<void>();
		const closing = Promise.withResolvers<void>();
		override = (path) => {
			if (path.endsWith("/second/history"))
				return lag.promise.then(() => json({ session: link, messages: [] }));
			if (path.endsWith("/campaign-history/second"))
				return closing.promise.then(() => json(receipt));
		};
		submit = () => json({}, 409);
		await refresh();
		try {
			expect(button("Send")).toBe(stale);
			await page.act(() => closing.resolve());
			await page.click(stale);
			expect(posts).toEqual([]);
			expect(button("Send")).toBeUndefined();
		} finally {
			await page.act(() => lag.resolve());
		}
		expect(get(".campaign-mode")).toBeTruthy();
		expect(page.container.textContent).toContain("Keep this draft");
	});
test("a closed campaign is not presented as another transfer option", async () => {
	closed.add("first");
	await boot();
	expect(get(".standing-proposals")?.textContent).not.toContain(
		"Campaign 1 is also open",
	);
	await click(review);
	expect(get(".standing-editor")?.textContent).toContain(
		"original instructions",
	);
	expect(get(".standing-editor")?.textContent).not.toContain(
		"Campaign 1 keeps its own list",
	);
});
test("an undelivered confirmation stays locked until an exact manual check, which only restores the owner’s edited form", async () => {
	await boot();
	await edit();
	await twice(confirm);
	expect(posts).toHaveLength(1);
	expect(button(check)).toBeDefined();
	override = (path) => (path === exact ? json({}, 503) : undefined);
	await click(check);
	expect(button(confirm)).toBeUndefined();
	override = () => undefined;
	reads.length = 0;
	await twice(check);
	expect(reads).toContain(exact);
	expect(posts).toHaveLength(1);
	expect(button(confirm)?.disabled).toBe(false);
	expect(page.container.querySelector("textarea")?.value).toBe(
		"Reviewed duties",
	);
	submit = () => {
		proposal = { ...reviewed, status: "confirmed", version: 3, decidedAt: at };
		return json(proposal);
	};
	reads.length = 0;
	await twice(confirm);
	expect(reads).toContain(exact);
	expectOneRetry();
	expect(button(confirm)).toBeUndefined();
});
test("a spent decision between a check and the next deliberate confirmation cannot be resent", async () => {
	await boot();
	await edit();
	await click(confirm);
	await click(check);
	expect(button(confirm)?.disabled).toBe(false);
	proposal = { ...reviewed, status: "refused", version: 3, decidedAt: at };
	await click(confirm);
	expect(posts).toHaveLength(1);
});
for (const action of ["refuse", "cancel"])
	test(`manual recovery of ${action} does not replay the action or change its version`, async () => {
		proposal = action === "refuse" ? pending : owner;
		const name = action === "refuse" ? decline : "Cancel request";
		await boot("overview:audit");
		await twice(name);
		expect(button(name)?.disabled).toBe(true);
		await twice(check);
		expect(posts).toEqual([
			{ path: `${exact}/${action}`, body: { version: 1 } },
		]);
		expect(button(name)?.disabled).toBe(false);
		await twice(name);
		expectOneRetry();
	});
for (const cid of [undefined, "first"])
	test(`a lost initiation (${cid ?? "unbound"}) can be retried with the same UUID after checking every page`, async () => {
		proposal = undefined;
		task = { ...base, standingPending: undefined };
		await boot(cid && thread(cid));
		if (!cid) await click("Task actions");
		await twice(request);
		expect(posts).toHaveLength(1);
		expect(posts[0]?.body).toEqual({
			requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
			...(cid && { conversationId: cid }),
		});
		if (!cid) await click("Task actions");
		expect(button(request)?.disabled).toBe(true);
		if (!cid) await click("Close");
		override = (path, query) =>
			path === list
				? query.has("cursor")
					? json({}, 503)
					: json({ requests: [], more: true, cursor: "page2" })
				: undefined;
		await click(check);
		expect(button("Retry request")).toBeUndefined();
		override = () => undefined;
		await refresh();
		await twice(check);
		expect(posts).toHaveLength(1);
		expect(button("Retry request")?.disabled).toBe(false);
		submit = () => {
			proposal = { ...owner, conversationId: cid ?? null };
			return json(proposal);
		};
		await twice("Retry request");
		expectOneRetry();
		expect(button("Cancel request")).toBeDefined();
	});
test("a late initiation that appears after the check prevents a second write", async () => {
	proposal = undefined;
	await boot();
	await click("Task actions");
	await click(request);
	await click(check);
	proposal = owner;
	await twice("Retry request");
	expect(posts).toHaveLength(1);
	expect(button("Cancel request")?.disabled).toBe(false);
});
test("a check that returns another request cannot unlock the decision", async () => {
	await boot();
	await twice(decline);
	override = (path) =>
		path === exact ? json({ ...reviewed, id: "different" }) : undefined;
	await click(check);
	expect(button(decline)?.disabled).toBe(true);
	expect(button(check)).toBeDefined();
	expect(posts).toHaveLength(1);
});
test("a recovered initiation stays with its own origin and is rechecked before posting after navigation", async () => {
	proposal = undefined;
	await boot(thread("first"));
	await click(request);
	await click(check);
	await page.act(() => navigate("tasks", thread("second")));
	expect(button("Retry request")).toBeUndefined();
	expect(button(request)?.disabled).toBe(false);
	await page.act(() => navigate("tasks", thread("first")));
	const held = Promise.withResolvers<Response>();
	override = (path) => (path === list ? held.promise : undefined);
	await twice("Retry request");
	await page.act(() => navigate("tasks"));
	await page.act(() => held.resolve(json({ requests: [], more: false })));
	expect(posts).toHaveLength(1);
});
test("a delayed second page that finds a pending owner request leaves no retry action", async () => {
	proposal = undefined;
	await boot();
	await click("Task actions");
	await click(request);
	override = (path, query) =>
		path === list
			? query.has("cursor")
				? json({ requests: [owner], more: false })
				: json({ requests: [], more: true, cursor: "page2" })
			: undefined;
	await click(check);
	expect(posts).toHaveLength(1);
	expect(button("Retry request")).toBeUndefined();
	expect(button("Cancel request")?.disabled).toBe(false);
});
