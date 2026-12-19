import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import {
	APP_PROTOCOL_VERSION,
	type TaskDetailView,
	type TaskWorkSource,
	type WorkSourceEntry,
} from "../src/api-types.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { hrefFor, navigate, setRouting, useRoute } from "./lib/router.ts";
import { useWorkNavigation, WorkContext } from "./lib/work-return.ts";
import { segmentKey } from "./lib/work-segment.ts";
import TaskBoardPage from "./pages/task-board.tsx";
import { draftOverview } from "./standing-draft-fixture.ts";
import { config, viewport } from "./workspace-fixture.tsx";

const at = "2026-12-01T01:00:00Z";
const session = {
	taskId: "entry",
	conversationId: "outing",
	agent: "scribe",
	assignmentVersion: 3,
	createdAt: at,
};
const archive = {
	kind: "archive",
	room: "app:agent.notes",
	generation: "a".repeat(64),
	segment: 41,
} as const;
const room = { ...archive, kind: "room" } as const;
const entry: WorkSourceEntry = {
	...room,
	at,
	kind: "agent",
	name: "notes",
	displayName: "Notebook",
	message: 42,
	current: true,
	readOnly: false,
	helper: false,
	preview: "Earlier conversation",
	schedules: [],
	unread: 0,
};
function child(source?: TaskWorkSource, standing = true): TaskDetailView {
	return {
		id: session.taskId,
		title: "Check citations",
		version: 4,
		assignmentVersion: 3,
		assignee: session.agent,
		status: "open",
		createdAt: at,
		updatedAt: at,
		description: "Independent brief",
		progress: "",
		handoff: "",
		history: [],
		sessions: [session],
		...(standing && { standing: true }),
		work: {
			...(source && { source }),
			...(!standing && {
				initial: { ...session, version: 3, document: "Original handoff" },
			}),
		},
	};
}
function listing(task: TaskDetailView, text = "Last reply") {
	const preview = { text, count: 7, at };
	return Response.json({
		tasks: [{ ...task, sessions: [{ ...session, preview }] }],
		rules: [{ name: session.agent, displayName: "Scribe" }],
		more: false,
		campaigns: true,
		standing: true,
	});
}
const ready = () =>
	store.dispatch({
		type: "ready",
		principal: "owner",
		name: "Owner",
		protocol: APP_PROTOCOL_VERSION,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
let page: TestPage;
let restore: () => void;
let list: () => Response | Promise<Response>;
let detail: () => Response | Promise<Response>;
const reads: string[] = [];
const find = (selector: string) => page.container.querySelector(selector);
const origin = () => find(".work-origin")?.getAttribute("href");
const go = (key?: string) => page.act(() => navigate("tasks", key));
const refresh = () => page.act(() => tapFrame({ type: "changed" }));
const restored = () => hrefFor("tasks", segmentKey(room));
function Board() {
	const route = useRoute();
	const visit = useWorkNavigation(true, route);
	return (
		<ConfigContext.Provider value={config}>
			<WorkContext.Provider value={visit}>
				<TaskBoardPage routeKey={route.key} />
			</WorkContext.Provider>
		</ConfigContext.Provider>
	);
}
beforeAll(async () => {
	page = await openPage();
	setRouting("/app");
	await loadKit();
});
afterEach(async () => {
	await page.render(null);
	restore();
});
afterAll(async () => {
	setRouting(undefined);
	await page.unmount();
	await releaseDom();
});
async function boot(first = child(archive)) {
	viewport(1440);
	window.history.replaceState(null, "", "/app/tasks");
	ready();
	list = () => listing(first);
	detail = () => Response.json(first);
	const spy = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname.slice(5);
		reads.push(path);
		if (new Headers(init?.headers).get("x-task-principal") !== "owner")
			return Response.json({}, { status: 403 });
		if (path === "tasks") return list();
		if (path === "tasks/entry") return detail();
		if (path === "tasks/status") return Response.json({ cards: [] });
		if (path === "tasks/sources")
			return Response.json({ entries: [entry], more: false });
		if (path === "tasks/entry/standing")
			return Response.json(draftOverview("Scheduled brief"));
		if (path === "tasks/entry/campaign-history")
			return Response.json({ total: 1, campaigns: [], more: false });
		if (path === "tasks/entry/sessions/outing/history")
			return Response.json({ session, messages: [] });
		return Response.json({ entries: [], more: false });
	}) as typeof fetch);
	restore = () => spy.mockRestore();
	await page.render(<Board />);
	reads.length = 0;
}

test("a scheduled branch stays open without its now unreadable original", async () => {
	await boot();
	detail = () => Response.json(child());
	await go("task:entry");
	expect(find(".standing-overview")?.textContent).toContain("Scheduled brief");
	expect(origin()).toBeUndefined();
	expect(reads).not.toContain("tasks/entry/sessions/outing/history");
});

test("a restored room replaces the archived route for the same segment", async () => {
	await boot();
	detail = () => Response.json(child(room));
	await go("task:entry");
	expect(origin()).toBe(restored());
	await page.click(find(".work-origin"));
	expect(reads).toContain(`tasks/sources/${encodeURIComponent(room.room)}`);
	expect(reads.some((path) => path.startsWith("archive/"))).toBeFalse();
});

test("a detached conversation retains its preview, handoff and own index row", async () => {
	await boot(child(room, false));
	detail = () => Response.json(child(undefined, false));
	expect(find(".work-index")?.textContent).toContain("1 branch");
	await go("outing");
	expect(find(".task-chat")?.textContent).toContain("Last reply");
	expect(find(".task-chat")?.textContent).toContain("7 messages");
	expect(find(".task-history")?.textContent).toContain("Original handoff");
	expect({ link: origin(), index: find(".work-index")?.textContent }).toEqual({
		link: undefined,
		index: expect.stringContaining("Check citations"),
	});
	await go();
	expect(find(".work-index")?.textContent).toContain("Check citations");
	expect(find(".work-index")?.textContent).not.toContain("1 branch");
});

async function search() {
	const input = find(".work-index input");
	if (!(input instanceof HTMLInputElement)) throw Error("Missing search");
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, "Check");
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

test("a newer search result updates the source, not the open conversation or preview", async () => {
	await boot(child(room, false));
	await go("outing");
	expect(origin()).toBe(restored());
	list = () => listing(child(undefined, false), "Search preview");
	await search();
	expect(find(".work-index")?.textContent).toContain("Check citations");
	expect(reads.filter((path) => path === "tasks/entry")).toHaveLength(1);
	expect(origin()).toBeUndefined();
	expect(find(".task-chat")?.textContent).toContain("Last reply");
});

test("a search seeing a later task revision cannot revive a link removed by detail", async () => {
	await boot();
	detail = () => Response.json(child());
	await go("task:entry");
	expect(origin()).toBeUndefined();
	list = () => listing({ ...child(), version: 5, title: "Check notes" });
	await search();
	expect(find(".work-index")?.textContent).toContain("Check notes");
	expect(find(".standing-overview")?.textContent).toContain("Check citations");
	expect(origin()).toBeUndefined();
});

test("a delayed listing cannot undo a later detail from the same refresh", async () => {
	await boot();
	await go("task:entry");
	expect(origin()).toBe(hrefFor("tasks", segmentKey(archive)));
	const old = Promise.withResolvers<Response>();
	list = () => old.promise;
	detail = () => Response.json(child(room));
	await refresh();
	expect(origin()).toBe(restored());
	await page.act(() => old.resolve(listing(child(archive))));
	expect(origin()).toBe(restored());
});

test("a new listing can remove the link before a delayed detail; the next detail can restore it", async () => {
	await boot();
	await go("task:entry");
	const old = Promise.withResolvers<Response>();
	const next = Promise.withResolvers<Response>();
	detail = () => old.promise;
	await refresh();
	list = () => listing(child());
	detail = () => next.promise;
	await refresh();
	expect(origin()).toBeUndefined();
	await page.act(() => old.resolve(Response.json(child(archive))));
	expect(origin()).toBeUndefined();
	await page.act(() => next.resolve(Response.json(child(room))));
	expect(origin()).toBe(restored());
});

test("the same owner reconnecting cannot inherit a late source from the old grant", async () => {
	await boot();
	const old = Promise.withResolvers<Response>();
	detail = () => old.promise;
	await go("task:entry");
	list = () => listing(child());
	detail = () => Response.json(child());
	await page.act(() => {
		ready();
	});
	await page.act(() => old.resolve(Response.json(child(archive))));
	expect(find(".standing-overview")?.textContent).toContain("Check citations");
	expect(origin()).toBeUndefined();
});

test("a denied detail cannot be reopened by an in-flight listing", async () => {
	await boot();
	await go("task:entry");
	const old = Promise.withResolvers<Response>();
	list = () => old.promise;
	detail = () => Response.json({}, { status: 404 });
	await refresh();
	await page.act(() => old.resolve(listing(child(room))));
	expect(find(".standing-overview")).toBeNull();
	expect(origin()).toBeUndefined();
	expect(find(".work-index")?.textContent).not.toContain("Check citations");
	list = () => listing(child());
	detail = () => Response.json(child());
	await refresh();
	expect(find(".standing-overview")?.textContent).toContain("Check citations");
	expect(origin()).toBeUndefined();
});

test("an older task revision cannot override a newer listing's source", async () => {
	await boot({ ...child(room), version: 5 });
	detail = () => Response.json(child());
	await go("task:entry");
	expect(origin()).toBe(restored());
});
