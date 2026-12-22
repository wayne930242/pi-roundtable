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
	type TaskTodoView,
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
const session = (conversationId: string) => ({
	conversationId,
	taskId: "audit",
	assignmentVersion: 1,
	agent: "scribe",
	createdAt: at,
});
const first = session("first");
const second = session("second");
const base: TaskDetailView = {
	id: "audit",
	version: 4,
	assignmentVersion: 1,
	assignee: "scribe",
	status: "open",
	title: "Check drafts",
	description: "One audit",
	progress: "",
	handoff: "",
	createdAt: at,
	updatedAt: at,
	history: [],
	sessions: [first, second],
	standingPending: true,
};
const root = "api/tasks/audit";
const list = `${root}/standing/requests`;
const exact = `${list}/proposal`;
const confirm = "Confirm standing task";
const open = "Review and confirm";
const request = "Request standing task";
const original: StandingRequestView = {
	id: "proposal",
	taskId: "audit",
	conversationId: "second",
	agent: "scribe",
	reason: "Repeated checks",
	suggestedSchedule: "Last Friday at 16:00",
	futureWork: "Check every new draft",
	createdAt: at,
	status: "pending",
	version: 1,
	decidedAt: null,
};
const reviewed: StandingRequestView = {
	...original,
	version: 2,
	review: {
		agent: "guide",
		taskVersion: 4,
		duplicateCheck: "Earlier audit complete. No merge.",
		document: "Check each issue",
	},
};
const owner: StandingRequestView = {
	...original,
	agent: null,
	reason: null,
	suggestedSchedule: null,
	futureWork: null,
	conversationId: null,
};
const row = (link: typeof first, number: number) => ({
	...link,
	number,
	closed: closed.has(link.conversationId),
	startedAt: at,
	title: base.title,
	preview: "",
});
const item = (
	title: string,
	progress: TaskTodoView["progress"],
): TaskTodoView => ({
	id: title,
	title,
	progress,
	assignee: "scribe",
	version: 1,
	assignmentVersion: 1,
	threadId: null,
	createdBy: null,
	createdAt: at,
	dependencies: [],
	unmetDependencies: 0,
	result: null,
	completedAt: null,
});
const json = (body: unknown, status = 200) => Response.json(body, { status });
const get = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const text = () => page.container.textContent;
const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(el) =>
			el.textContent.trim() === label ||
			el.getAttribute("aria-label") === label,
	);
const click = (label: string) => page.click(button(label) ?? null);
async function fill(name: string, value: string, index = 0) {
	const el = page.container.querySelectorAll(`[name="${name}"]`)[index];
	if (!el) throw new Error(`Missing ${name}`);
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
function ready(principal = "owner") {
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal,
		name: principal,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
}
let page: TestPage;
const events = globalThis.EventSource;
let restore: () => void;
let task: TaskDetailView;
let proposal: StandingRequestView | undefined;
let supported: boolean;
let closed: Set<string>;
let override: (
	path: string,
	query: URLSearchParams,
) => Response | Promise<Response> | undefined;
interface Post {
	path: string;
	body: Record<string, unknown>;
}
let post: (p: Post) => Response | Promise<Response>;
const posts: Post[] = [];
const reads: string[] = [];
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
beforeEach(() => {
	task = base;
	proposal = reviewed;
	supported = true;
	closed = new Set();
	posts.length = reads.length = 0;
	override = () => undefined;
	post = ({ path }) => {
		if (path === list) proposal = owner;
		else if (proposal)
			proposal = {
				...proposal,
				status: path.endsWith("/confirm")
					? "confirmed"
					: path.endsWith("/refuse")
						? "refused"
						: "cancelled",
				version: proposal.version === 1 ? 2 : 3,
				decidedAt: at,
			};
		return json(proposal);
	};
	ready();
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname.slice(1);
		const query = url.searchParams;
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
			const p = { path, body: JSON.parse(String(init.body)) };
			posts.push(p);
			return post(p);
		}
		reads.push(String(input));
		const custom = override(path, query);
		if (custom) return custom;
		if (path === "api/tasks")
			return json({
				tasks: [task],
				more: false,
				campaigns: true,
				todos: true,
				...(supported && { standing: true }),
				rules: [
					{ name: "scribe", displayName: "Scribe" },
					{ name: "proof", displayName: "Reader" },
					{ name: "guide", displayName: "Coordinator" },
				],
			});
		if (path === "api/tasks/status") return json({ cards: [] });
		if (path === root) return json(task);
		if (path === list)
			return json(
				query.get("cursor") === "inbox & 2"
					? { requests: proposal ? [proposal] : [], more: false }
					: {
							requests: [
								{
									...owner,
									id: "past",
									status: "refused",
									version: 2,
									decidedAt: at,
								},
							],
							more: true,
							cursor: "inbox & 2",
						},
			);
		if (path === exact) return proposal ? json(proposal) : json({}, 404);
		if (path === `${root}/campaign-history`)
			return json({
				total: 2,
				matches: 2,
				...(query.get("cursor") === "older & 1"
					? { campaigns: [row(first, 1)], more: false }
					: { campaigns: [row(second, 2)], more: true, cursor: "older & 1" }),
			});
		for (const [index, link] of [first, second].entries()) {
			const cid = link.conversationId;
			if (path === `${root}/sessions/${cid}/history`)
				return json({ session: link, messages: [] });
			if (path === `${root}/campaign-history/${cid}`)
				return json({
					...row(link, index + 1),
					total: 2,
					closing: closed.has(cid)
						? {
								...link,
								closedAt: at,
								result: "All checked",
								evidence: "Notes",
								unfinished: [],
							}
						: null,
				});
			if (path === `${root}/campaigns/${cid}/todos`) {
				if (query.get("limit") === "1")
					return json({
						total: cid === "second" ? 1 : 4,
						todos: [],
						more: false,
					});
				if (cid === "second")
					return json({
						todos: [item("Origin work", { status: "pending" })],
						more: false,
					});
				return json(
					query.get("cursor") === "todos & 2"
						? {
								todos: [
									item("Waiting item", {
										status: "waiting",
										who: "You",
										what: "Send audio",
									}),
									item("Blocked item", {
										status: "blocked",
										text: "Missing notes",
									}),
								],
								more: false,
							}
						: {
								todos: [
									item("Check list", { status: "pending" }),
									item("Review draft", { status: "working", text: "Reading" }),
								],
								more: true,
								cursor: "todos & 2",
							},
				);
			}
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
async function boot(width = 1440, key = "task:audit") {
	viewport(width);
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(key)}`,
	);
	await page.render(<App />);
	await page.act(() => Bun.sleep(20));
	expect(text()).toContain("Check drafts");
}
async function edit() {
	await click(open);
	await fill("standing-document", "Check every table. Do not send.");
	await fill("standing-assignee", "proof");
	await fill("standing-kind", "monthly-last-weekday");
	await fill("standing-weekday", "fri");
	await fill("standing-time", "16:00");
}
const choose = (id: string) =>
	page.click(get(`input[type=radio][value="${id}"]`));
const twice = (name: string) =>
	page.act(() => {
		const b = button(name);
		if (!b) throw new Error(name);
		b.click();
		b.click();
	});

test("desktop: owner sees the real paged proposal and chooses another campaign, all unfinished items, two schedules and one exact decision", async () => {
	await boot();
	expect(get(".task-index")?.textContent).toContain("Standing request pending");
	for (const line of [
		"Repeated checks",
		"Last Friday at 16:00",
		"Check every new draft",
		"Earlier audit complete. No merge.",
		"Coordinator",
	])
		expect(text()).toContain(line);
	await edit();
	expect(get("input[type=radio]:checked")).toBeNull();
	expect(button(confirm)?.disabled).toBe(true);
	expect(text()).toContain("4 unfinished");
	await choose("second");
	expect(text()).toContain("Origin work");
	await choose("first");
	expect(text()).not.toContain("Origin work");
	for (const line of [
		"Check list",
		"Review draft",
		"Waiting item",
		"Blocked item",
		"Missing notes",
		"Send audio",
	])
		expect(text()).toContain(line);
	await click("Add schedule");
	await fill("standing-kind", "once", 1);
	await fill("standing-date", "2099-06-01");
	await fill("standing-time", "08:00", 1);
	expect(posts).toEqual([]);
	await twice(confirm);
	expect(posts).toEqual([
		{
			path: `${exact}/confirm`,
			body: {
				version: 2,
				taskVersion: 4,
				source: "first",
				assignee: "proof",
				document: "Check every table. Do not send.",
				schedules: [
					{ kind: "monthly-last-weekday", weekday: "fri", time: "16:00" },
					{ kind: "once", date: "2099-06-01", time: "08:00" },
				],
			},
		},
	]);
});
test("phone: a campaign proposal without a coordinator review has no invented draft or check, and can be refused", async () => {
	proposal = original;
	await boot(390, "campaigns:audit:second");
	expect(get(".campaign-thread")?.textContent).toContain(original.reason);
	expect(button(open)).toBeUndefined();
	expect(text()).not.toContain("Earlier audit complete");
	await twice("Keep as a regular task");
	expect(posts).toEqual([{ path: `${exact}/refuse`, body: { version: 1 } }]);
});
test("owner initiation from task overview is unbound, uses a UUID once, and cancelling a request only sends its version", async () => {
	task = { ...base, standingPending: undefined };
	proposal = undefined;
	await boot(390);
	await click("Task actions");
	await twice(request);
	expect(posts).toEqual([
		{
			path: list,
			body: { requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) },
		},
	]);
	expect(button(open)).toBeUndefined();
	await click("Task overview");
	await click("Cancel request");
	expect(posts[1]).toEqual({ path: `${exact}/cancel`, body: { version: 1 } });
});
test("an empty first page of open campaigns is not proof that none is open", async () => {
	closed.add("second");
	await boot();
	await edit();
	expect(button(confirm)?.disabled).toBe(true);
	await choose("first");
	await click(confirm);
	expect(posts[0]?.body.source).toBe("first");
});
test("no open campaign: null source, no work started", async () => {
	closed = new Set(["first", "second"]);
	await boot(390);
	await edit();
	await click(confirm);
	expect(posts).toHaveLength(1);
	expect(posts[0]?.body.source).toBeNull();
});
test("no capability: no badge, requests or promotion writes", async () => {
	supported = false;
	await boot();
	expect(button(request)).toBeUndefined();
	expect(button(open)).toBeUndefined();
	expect(text()).not.toContain("Standing request pending");
	expect(reads.some((path) => path.includes("/standing"))).toBe(false);
});
test("a lost response is reconciled by exact reads, not another confirmation", async () => {
	await boot();
	await edit();
	await choose("first");
	post = () => {
		proposal = { ...reviewed, status: "confirmed", version: 3, decidedAt: at };
		throw new Error("lost reply");
	};
	override = (path) =>
		path === `${root}/standing`
			? json({
					settings: {
						...posts[0]?.body,
						assignmentVersion: 5,
						id: "proposal",
						taskId: "audit",
						timeZone: "Asia/Taipei",
					},
					schedules: [],
					nextRun: null,
				})
			: undefined;
	await twice(confirm);
	expect(posts).toHaveLength(1);
	expect(reads).toContain(`${root}/standing`);
	expect(button(confirm)).toBeUndefined();
	expect(text()).toContain("Standing task confirmed.");
	task = {
		...base,
		standingPending: undefined,
		standing: true,
		assignmentVersion: 5,
		version: 6,
		assignee: "proof",
		description: "Check every table. Do not send.",
	};
	const saved = override;
	const todos = [item("Transferred", { status: "pending" })];
	override = (path, query) =>
		path === `${root}/todos`
			? json({ todos, more: false })
			: saved(path, query);
	await page.act(() => tapFrame({ type: "changed" }));
	await click("Task overview");
	expect(get(".todo-board")?.textContent).toContain("Transferred");
	expect(get(".standing-overview")?.textContent).toContain(task.description);
	expect(button("Start a campaign")).toBeDefined();
	expect(get(".standing-proposals")).toBeNull();
	expect(posts).toHaveLength(1);
});
test("an exact recheck beats the cached listing; a spent request cannot be confirmed", async () => {
	await boot();
	await edit();
	await choose("first");
	override = (path) =>
		path === exact
			? json({ ...reviewed, status: "refused", version: 3, decidedAt: at })
			: undefined;
	await click(confirm);
	expect(posts).toHaveLength(0);
});
test("an old revision cannot be adopted silently and a principal change forgets private drafts", async () => {
	await boot();
	await edit();
	await choose("first");
	const held = button(confirm);
	task = { ...task, version: 5 };
	await page.act(() => tapFrame({ type: "changed" }));
	await page.act(() => held?.click());
	expect(posts).toEqual([]);
	await page.act(() => ready("another"));
	expect(text()).not.toContain("Repeated checks");
	expect(get("[name=standing-document]")).toBeNull();
});
test("phone cancel is a single terminal decision and never activates a schedule", async () => {
	await boot(390, "campaigns:audit:second");
	await edit();
	await choose("first");
	await twice("Cancel");
	expect(posts).toEqual([{ path: `${exact}/cancel`, body: { version: 2 } }]);
	expect(get(".campaign-thread")).toBeTruthy();
});
test("returning to a safe draft retains edits but not a selection or an old confirmation gesture", async () => {
	await boot();
	await edit();
	await choose("first");
	const held = button(confirm);
	await fill("standing-document", "Revised duties");
	await page.act(() => held?.click());
	expect(posts).toEqual([]);
	await click("Standing request");
	await click(open);
	expect((get("[name=standing-document]") as HTMLTextAreaElement).value).toBe(
		"Revised duties",
	);
	expect((get("[name=standing-time]") as HTMLInputElement).value).toBe("16:00");
	expect(button(confirm)?.disabled).toBe(true);
	expect(posts).toEqual([]);
});
test("failed preview continuation never exposes a partial list or allows a transfer", async () => {
	await boot();
	await edit();
	override = (path, query) =>
		path.endsWith("/first/todos") && query.has("cursor")
			? json({}, 404)
			: undefined;
	await choose("first");
	expect(text()).not.toContain("Check list");
	expect(button(confirm)?.disabled).toBe(true);
	override = () => undefined;
	await click("Try again");
	expect(text()).toContain("Blocked item");
	expect(button(confirm)?.disabled).toBe(false);
});

for (const mismatch of ["source", "assignment"]) {
	test(`lost reply: no retry when pending, no match with another ${mismatch}`, async () => {
		await boot();
		await edit();
		await choose("first");
		post = () => {
			throw new Error("no reply");
		};
		await twice(confirm);
		expect(button("Check decision")).toBeDefined();
		proposal = { ...reviewed, status: "confirmed", version: 3, decidedAt: at };
		override = (path) =>
			path === `${root}/standing`
				? json({
						settings: {
							...posts[0]?.body,
							assignmentVersion: mismatch === "assignment" ? 1 : 5,
							source: mismatch === "source" ? "second" : "first",
							id: "proposal",
							taskId: "audit",
							timeZone: "Asia/Taipei",
						},
					})
				: undefined;
		await click("Check decision");
		expect(text()).toContain("A different decision");
		expect(text()).not.toContain("Standing task confirmed.");
		expect(posts).toHaveLength(1);
	});
}

for (const change of ["identity", "route", "capability", "revision"])
	test(`no write when ${change} changes during exact revalidation`, async () => {
		await boot();
		await edit();
		await choose("first");
		const pending = Promise.withResolvers<Response>();
		override = (path) => (path === exact ? pending.promise : undefined);
		await click(confirm);
		expect(reads).toContain(exact);
		if (change === "identity") await page.act(() => ready("someone"));
		else if (change === "route") await page.act(() => navigate("tasks"));
		else {
			if (change === "capability") supported = false;
			else task = { ...task, version: 5 };
			await page.act(() => tapFrame({ type: "changed" }));
		}
		await page.act(() => pending.resolve(json(reviewed)));
		expect(posts).toEqual([]);
	});

test("a late preview cannot replace another campaign after navigation", async () => {
	await boot();
	await edit();
	const pending = Promise.withResolvers<Response>();
	override = (path) =>
		path.endsWith("/first/todos") ? pending.promise : undefined;
	await choose("first");
	expect(button(confirm)?.disabled).toBe(true);
	await choose("second");
	expect(text()).toContain("Origin work");
	await page.act(() =>
		pending.resolve(
			json({
				todos: [item("Wrong campaign", { status: "pending" })],
				more: false,
			}),
		),
	);
	expect(text()).not.toContain("Wrong campaign");
	await page.act(() => navigate("tasks"));
	expect(!!get(".steady-pane:not([inert]) [name=standing-document]")).toBe(
		false,
	);
	expect(posts).toEqual([]);
});
