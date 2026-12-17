import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import {
	APP_PROTOCOL_VERSION,
	type ConfigView,
	type TaskDetailView,
	type WorkSourceEntry,
} from "../src/api-types.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate, setRouting, useRoute } from "./lib/router.ts";
import { useWorkNavigation, WorkContext } from "./lib/work-return.ts";
import { segmentKey } from "./lib/work-segment.ts";
import TaskBoardPage from "./pages/task-board.tsx";
import { viewport } from "./workspace-fixture.tsx";

const config: ConfigView = {
	title: "Work",
	timeZone: "UTC",
	mountPath: "/app",
	panes: ["rooms"],
	app: {
		protocol: "test",
		surface: "app",
		openCoordinator: true,
		taskWorkspace: true,
	},
};
const rules = [{ name: "scribe", displayName: "Scribe" }];
const at = "2026-10-12T01:00:00Z";
const task: TaskDetailView = {
	id: "brief",
	title: "Retained title",
	assignee: "scribe",
	createdAt: at,
	updatedAt: at,
	version: 1,
	assignmentVersion: 1,
	status: "open",
	work: {},
	description: "On file",
	progress: "",
	handoff: "",
	sessions: [],
	history: [],
};
const source: WorkSourceEntry = {
	room: "app:agent.scribe",
	generation: "b".repeat(64),
	segment: 41,
	message: 42,
	at,
	name: "scribe",
	kind: "agent",
	displayName: "Notebook",
	preview: "Retained preview",
	current: true,
	readOnly: false,
	helper: false,
	schedules: [],
	unread: 0,
};
const link = { ...source, kind: "room" } as const;
const json = (data: unknown, status = 200) => Response.json(data, { status });
const tasks = (entry = task) => json({ rules, tasks: [entry], more: false });
const entries = (preview: string) =>
	json({ entries: [{ ...source, preview }], more: false });
let page: TestPage;
let restore: () => void;
let memory: NonNullable<ReturnType<typeof useWorkNavigation>>["memory"];
function Board() {
	const route = useRoute();
	const visit = useWorkNavigation(true, route);
	if (!visit) throw Error("Missing board owner");
	memory = visit.memory;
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
	setRouting(config.mountPath);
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
async function boot(
	read: (
		path: string,
		query: URLSearchParams,
	) => Response | Promise<Response> | undefined,
	width = 1440,
) {
	viewport(width);
	window.history.replaceState(null, "", "/app/tasks");
	store.dispatch({
		type: "ready",
		principal: "owner",
		name: "Owner",
		protocol: APP_PROTOCOL_VERSION,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname.slice(5);
		const result = read(path, url.searchParams);
		if (result) return result;
		if (path === "tasks/status") return json({ cards: [] });
		if (path === "tasks") return json({ rules, tasks: [], more: false });
		if (["tasks/sources", "tasks/receivers", "archive/history"].includes(path))
			return json({ entries: [], more: false });
		return json({}, 404);
	}) as typeof fetch);
	restore = () => fetcher.mockRestore();
	await page.render(<Board />);
}
const find = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
const index = () => find(".task-index")?.textContent;
const click = (text: string) =>
	page.click(
		[...page.container.querySelectorAll("button")].find(
			(button) =>
				button.getAttribute("aria-label") === text ||
				button.textContent.includes(text),
		) ?? null,
	);
const refresh = () => page.act(() => tapFrame({ type: "changed" }));
const back = () => page.act(() => navigate("tasks"));
async function edit(text: string, selector = ".task-index input") {
	const el = find(selector);
	if (!el) throw Error(`Missing ${selector}`);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set?.call(el, text);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

for (const kind of ["task", "room", "archive"] as const) {
	test(`${kind}: only a fresh same-board search restores the row, never the old detail or draft`, async () => {
		const path =
			kind === "task"
				? "tasks"
				: kind === "room"
					? "tasks/sources"
					: "archive/history";
		const detail = `${path}/${kind === "task" ? task.id : encodeURIComponent(source.room)}`;
		const old = Promise.withResolvers<Response>();
		const fresh = { ...task, title: "Fresh result" };
		const hit = (label: string) =>
			kind === "task" ? tasks({ ...task, title: label }) : entries(label);
		let denied = false;
		let restored = false;
		let delayed = false;
		await boot((url, query) => {
			if (url === path) {
				if (query.has("query")) return hit("Fresh result");
				if (denied) {
					delayed = true;
					return old.promise;
				}
				return hit("Retained result");
			}
			if (url !== detail) return;
			if (denied) return json({}, 404);
			if (kind === "task") return json(restored ? fresh : task);
			return json({
				...(kind === "room"
					? source
					: {
							room: source.room,
							generation: source.generation,
							segment: source.segment,
							readOnly: true,
						}),
				messages: [
					{
						id: source.message,
						room: source.room,
						kind: "owner",
						author: "Owner",
						text: restored ? "New body" : "Old body",
						at,
						files: [],
					},
				],
				more: false,
				newer: false,
			});
		});
		if (kind === "archive") await click("Past and archived");
		await click("Retained result");
		const field =
			kind === "room"
				? ".task-composer textarea"
				: ".handoff-editor textarea[name=document]";
		if (kind !== "archive") await edit("Private local draft", field);
		else expect(find(".work-message")?.textContent).toContain("Old body");
		denied = true;
		await refresh();
		expect(delayed).toBe(true);
		expect(index()).not.toContain("Retained result");
		expect(find(".work-message, .task-detail textarea")).toBeNull();
		await back();
		denied = false;
		restored = true;
		await page.act(() => old.resolve(hit("Late result")));
		expect(index()).not.toContain("Late result");
		await edit("Fresh");
		expect(index()).toContain("Fresh result");
		expect(find(".work-message, .task-detail textarea")).toBeNull();
		await click("Fresh result");
		if (kind !== "task")
			expect(find(".work-message")?.textContent).toContain("New body");
		if (kind !== "archive")
			expect((find(field) as HTMLTextAreaElement).value).toBe(
				kind === "task" ? fresh.description : "",
			);
		await edit("");
		expect(index()).not.toContain("Late result");
		expect(page.container.textContent).not.toContain("Old body");
	});
}

test("a second denial outranks a delayed regrant; a cursor cannot reauthorize an earlier snapshot", async () => {
	const late = Promise.withResolvers<Response>();
	const destination = { pane: "segment", link } as const;
	const key = segmentKey(link);
	let started = false;
	await boot((path, query) => {
		if (path !== "tasks/sources") return;
		if (query.has("cursor")) return entries("Old continuation");
		if (query.get("query") === "pending") {
			started = true;
			return late.promise;
		}
		if (query.has("query")) return entries("Current result");
		return json({
			entries: [{ ...source, segment: 2, preview: "Unrelated row" }],
			more: true,
			cursor: "next",
		});
	});
	memory.entries.set("visit", destination);
	memory.board.drafts.set(key, { text: "Removed", status: "editing" });
	await page.act(() => memory.forget(destination));
	await click("Load more");
	expect(index()).toContain("Unrelated row");
	expect(index()).not.toContain("Old continuation");
	await edit("pending");
	expect(started).toBe(true);
	await page.act(() => memory.forget(destination));
	await page.act(() => late.resolve(entries("Delayed regrant")));
	expect(index()).not.toContain("Delayed regrant");
	await edit("Current");
	expect(index()).toContain("Current result");
	expect(memory.entries.has("visit")).toBe(false);
	expect(memory.board.drafts.has(key)).toBe(false);
});

test("a fresh first task page cannot inherit an equal-count preview from before denial", async () => {
	let preview = "Old preview";
	await boot((path) => {
		if (path === "tasks")
			return tasks({
				...task,
				sessions: [
					{
						taskId: task.id,
						conversationId: "chat",
						assignmentVersion: 1,
						agent: "scribe",
						createdAt: at,
						preview: { text: preview, count: 1, at },
					},
				],
			});
	}, 390);
	expect(index()).toContain("Old preview");
	await page.act(() => memory.forget({ pane: "tasks", taskId: task.id }));
	expect(index()).not.toContain("Old preview");
	preview = "New preview";
	await refresh();
	expect(index()).toContain("New preview");
	expect(index()).not.toContain("Old preview");
});

for (const width of [390, 1440]) {
	test(`new work at ${width}px offers just direct chat and handoff`, async () => {
		await boot(
			(path) =>
				path === "tasks"
					? json({
							rules,
							tasks: [],
							more: width === 390,
							cursor: width === 390 ? "next" : undefined,
						})
					: undefined,
			width,
		);
		await click("New task");
		const picker = find(
			width === 390
				? "dialog[open] .work-choices"
				: ".work-picker .work-choices",
		);
		expect(picker?.querySelector('[aria-label="Scribe"]')).toBeTruthy();
		expect(
			picker?.querySelector('[aria-label="Write a handoff first"]'),
		).toBeTruthy();
		expect(picker?.textContent).not.toContain("Blank task");
	});
}
