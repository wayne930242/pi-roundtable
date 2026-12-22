import { afterEach, expect, spyOn, test } from "bun:test";
import { CATALOG } from "pi-roundtable/characters";
import {
	APP_PROTOCOL_VERSION,
	type TaskRuleView,
	type TasksView,
	type TaskTodoView,
} from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import { App } from "./app.tsx";
import {
	at,
	base,
	campaignRead,
	config,
	get,
	json,
	latest,
	old,
	page,
	rooms,
	root,
	running,
	type,
} from "./campaign-history-fixture.ts";
import { store } from "./lib/app-store.ts";
import { workspaceTasks } from "./lib/task-board-model.ts";
import { viewport } from "./workspace-fixture.tsx";

const scribe: TaskRuleView = {
	name: "scribe",
	displayName: "The editor",
	character: { v: 1, class: "knight", ...CATALOG.classes.knight.preset },
};
const scout = { name: "scout", displayName: "The scout" };
const guide = { name: "guide", displayName: "The guide" };
const listing: TasksView = {
	tasks: [base],
	rules: [scout],
	directory: [guide, scribe, scout],
	campaigns: true,
	todos: true,
	more: false,
};
const todo: TaskTodoView = {
	id: "check",
	title: "Verify totals",
	createdBy: null,
	createdAt: at,
	assignee: "guide",
	version: 3,
	assignmentVersion: 2,
	progress: { status: "pending" },
	dependencies: [],
	unmetDependencies: 0,
	threadId: null,
	result: null,
	completedAt: null,
};
const board = "api/tasks/entry/campaigns/latest/todos";
const BOX = '[data-pane="board"] .composer textarea';
const posts: { path: string; body: unknown }[] = [];
const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(el) =>
			el.getAttribute("aria-label") === label ||
			el.textContent.trim() === label,
	);
const click = (label: string) => page.click(button(label) ?? null);
let restore: (() => void) | undefined;
afterEach(async () => {
	await page.render(null);
	restore?.();
	store.dispatch({ type: "rooms_loaded", rooms: [] });
});
async function boot(
	key: string,
	view = listing,
	task = base,
	{ width = 1440, hooks = false, legacy = false, locale = "en" } = {},
) {
	viewport(width);
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: "owner",
		name: "Owner",
		uploads: { perMessage: 3, maxBytes: 100 },
	});
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(key)}`,
	);
	posts.length = 0;
	let item = todo;
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname.slice(1);
		if (path === "api/config")
			return json({
				...config,
				locale,
				panes: hooks ? [...config.panes, "webhooks"] : config.panes,
				app: { ...config.app, legacyNavigation: legacy },
			});
		if (path === "api/rooms") return json(rooms);
		if (path === "api/workspace") return json({ roots: [] });
		if (new Headers(init?.headers).get("x-task-principal") !== "owner")
			return json({}, 403);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			if (path === `${root}/old/followup`)
				return json({ session: old, version: 4, status: "answered" });
			if (path === `${board}/check/assign`) {
				item = { ...item, assignee: "scout", version: 4, assignmentVersion: 4 };
				return json(item);
			}
			if (path === `${board}/check/start`) return json({ status: "answered" });
			if (path === "api/tasks/entry") {
				task = { ...task, assignee: "scout", version: 5, assignmentVersion: 5 };
				return json(task);
			}
			if (path === "api/tasks/entry/sessions") {
				const session = { ...latest, agent: "scout", assignmentVersion: 5 };
				task = { ...task, version: 6, sessions: [...task.sessions, session] };
				return json({ session, version: 6 });
			}
			if (path.endsWith("/latest/send"))
				return json({
					session: task.sessions.at(-1),
					version: 6,
					status: "answered",
				});
			if (path === "api/tasks/entry/start")
				return json({
					session: {
						...latest,
						agent: task.assignee,
						assignmentVersion: task.assignmentVersion,
					},
					version: task.version + 1,
					status: "answered",
				});
			return json({}, 400);
		}
		if (path === "api/tasks") return json({ ...view, tasks: [task] });
		if (path === "api/tasks/entry/webhooks")
			return json({
				webhooks: [{ id: "alerts", name: "Build events", created: at }],
				unread: 0,
			});
		if (path === board) return json({ todos: [item], total: 1, more: false });
		if (path === `${board}/check`) return json(item);
		if (path.endsWith("/unused/history"))
			return json({
				session: base.sessions[0],
				messages: [
					{ id: "m", role: "user", text: "Cancelled input", files: [] },
				],
				requiresReassignment: true,
			});
		if (path.endsWith("/discussion"))
			return json({ threadId: null, comments: [], more: false });
		if (path.endsWith("/assignments"))
			return json({ assignments: [], more: false });
		return campaignRead(path, url.searchParams, task, true);
	}) as typeof fetch);
	restore = () => mock.mockRestore();
	await page.render(<App />);
	await page.act(() => Bun.sleep(20));
}

test("the directory preserves portraits and the original conversation without overriding a read-only card", async () => {
	await boot("latest");
	const [task] = workspaceTasks(listing, [], base, "UTC", new Set());
	expect(task?.assignee).toEqual({
		name: scribe.displayName,
		spec: scribe.character,
	});
	expect(task?.conversations[0]?.readOnly).toBe(false);
	const card = {
		...running("blocked"),
		...latest,
		status: "idle" as const,
		readOnly: true,
	};
	const [locked] = workspaceTasks(listing, [card], base, "UTC", new Set());
	expect(locked?.conversations[0]?.readOnly).toBe(true);
	expect(get(".task-detail")?.textContent).toContain(scribe.displayName);
	expect(get(".task-detail svg.av")).toBeTruthy();
	expect(get(BOX)).toBeTruthy();
});

test("a fixed knight can still answer about the exact closed campaign", async () => {
	await boot("campaigns:entry");
	await click("Load more campaigns");
	await click("Campaign 1");
	expect(button("Ask about this campaign")).toBeDefined();
	expect(!!button("Run again with current data")).toBe(false);
	expect(get(".campaign-closing")?.textContent).toContain(scribe.displayName);
	await click("Ask about this campaign");
	expect(!!button("Do it again · New campaign")).toBe(false);
	await type(".campaign-footer textarea", "Which table?");
	await click("Send");
	expect(posts).toMatchObject([
		{
			path: `${root}/old/followup`,
			body: { text: "Which table?", assignmentVersion: 1 },
		},
	]);
});

test("the existing to-do can be discussed, but starts only after explicit reassignment", async () => {
	await boot("todo:entry:latest:check");
	expect(button("Start work")?.disabled).toBe(true);
	expect(get(".todo-facts")?.textContent).toContain(guide.displayName);
	expect(get(".todo-footer textarea")).toBeTruthy();
	await click("Start work");
	expect(posts).toEqual([]);
	await click("Change assignee");
	expect(get('dialog [aria-label="The scout"]')).toBeTruthy();
	expect(
		get('dialog [aria-label="The guide"], dialog [aria-label="The editor"]'),
	).toBeNull();
	await page.click(get('dialog [aria-label="The scout"]'));
	await click("Reassign to The scout");
	expect(posts).toEqual([
		{ path: `${board}/check/assign`, body: { assignee: "scout", version: 3 } },
	]);
	await click("Start work");
	expect(posts[1]).toMatchObject({
		path: `${board}/check/start`,
		body: { version: 4 },
	});
});

test("new to-dos never use the display directory as a picker", async () => {
	await boot("campaigns:entry:latest");
	await click("New to-do");
	expect(get('dialog [aria-label="The scout"]')).toBeTruthy();
	expect(
		get('dialog [aria-label="The guide"], dialog [aria-label="The editor"]'),
	).toBeNull();
});

test("new tasks and handoffs only offer assignment targets", async () => {
	await boot("latest");
	await click("New task");
	expect(
		[...page.container.querySelectorAll('.new-task [role="radio"]')].map(
			(el) => el.textContent,
		),
	).toEqual(["Nobody yet", "The scout"]);
	await click("Write a handoff first");
	expect(
		[...page.container.querySelectorAll(".handoff-recipient option")].map(
			(el) => el.getAttribute("value"),
		),
	).toEqual(["", "scout"]);
	expect(posts).toEqual([]);
});

test("the saved handoff keeps its old recipient until saved, then requires a separate Start", async () => {
	await boot("task:entry", listing, { ...base, work: {}, sessions: [] });
	expect(button("Start")?.disabled).toBe(true);
	expect(button("Save draft")?.disabled).toBe(false);
	const select = page.container.querySelector<HTMLSelectElement>(
		".handoff-recipient select",
	);
	if (!select) throw new Error("Missing recipient");
	expect(select.value).toBe(scribe.name);
	const current = select.options[select.selectedIndex];
	expect(current?.textContent).toContain(scribe.displayName);
	expect(current?.hidden).toBe(true);
	expect(
		[...select.options].filter((el) => !el.disabled).map((el) => el.value),
	).toEqual(["", "scout"]);
	await page.act(() => {
		select.value = "scout";
		select.dispatchEvent(new Event("change", { bubbles: true }));
	});
	expect(button("Start")?.disabled).toBe(true);
	expect(posts).toEqual([]);
	await click("Save draft");
	expect(posts).toEqual([
		{
			path: "api/tasks/entry",
			body: { version: 4, change: { kind: "assign", agent: "scout" } },
		},
	]);
	expect(button("Start")?.disabled).toBe(false);
	await click("Start");
	expect(posts[1]).toEqual({
		path: "api/tasks/entry/start",
		body: { assignmentVersion: 5, version: 5, requestId: expect.any(String) },
	});
});

test("a blank assignment waits for an explicit choice before its first message", async () => {
	await boot("task:entry", listing, {
		...base,
		work: undefined,
		sessions: [],
		title: "",
		description: "",
	});
	expect(!!get(BOX)).toBe(false);
	await click("Assign knight");
	await page.click(get('dialog label:nth-of-type(2) input[type="radio"]'));
	await click("Assign");
	expect(posts).toEqual([
		{
			path: "api/tasks/entry",
			body: { version: 4, change: { kind: "assign", agent: "scout" } },
		},
	]);
	await type(BOX, "First request");
	await click("Send");
	expect(posts.slice(1)).toMatchObject([
		{
			path: "api/tasks/entry/sessions",
			body: { version: 5, assignmentVersion: 5 },
		},
		{
			path: "api/tasks/entry/sessions/latest/send",
			body: { version: 6, assignmentVersion: 5, text: "First request" },
		},
	]);
});

test("a cancelled input on a prepared link is readable but not a start", async () => {
	await boot("unused", listing, { ...base, work: undefined });
	expect(get(".turns")?.textContent).toContain("Cancelled input");
	expect(!!get(BOX)).toBe(false);
	expect(!!button("Start")).toBe(false);
	expect(!!button("New conversation")).toBe(false);
	await click("Assign knight");
	expect(get(".task-rule-sheet")?.textContent).toContain(scout.displayName);
	expect(posts).toEqual([]);
});

test("a standing repeat requires an eligible knight even when the original confirmation matches", async () => {
	await boot(
		"overview:entry",
		{ ...listing, standing: true },
		{ ...base, standing: true },
	);
	expect(get(".page-lead .lead-act")?.textContent).toBe("Assign knight");
	expect(get(".page-lead small")?.textContent).toContain(scribe.displayName);
	expect(!!button("Continue manually")).toBe(false);
	expect(!!button("Start a campaign")).toBe(false);
	expect(posts).toEqual([]);
});

for (const width of [375, 1440]) {
	for (const fixed of [true, false]) {
		test(`the Webhooks of a standing task are in its menu at ${width}px, fixed assignment: ${fixed}`, async () => {
			await boot(
				"task:entry",
				{ ...listing, standing: true, rules: fixed ? [scout] : [scribe] },
				{ ...base, standing: true },
				{ width, hooks: true },
			);
			expect(!!button("Start a campaign")).toBe(!fixed);
			await click("Task actions");
			await page.act(() => Bun.sleep(5));
			// A press puts the focus on the row, and the row is gone with its sheet.
			button("Webhook 1")?.focus();
			await click("Webhook 1");
			expect(get(".hook-panel")?.textContent).toContain("Build events");
			await click("Close");
			expect(document.activeElement?.getAttribute("aria-label")).toBe(
				"Task actions",
			);
			expect(button("Campaigns")).toBeDefined();
			expect(posts).toEqual([]);
		});
	}
}

for (const hooks of [false, true]) {
	test(`no standing shortcut without the pane or with legacy navigation: ${hooks}`, async () => {
		await boot(
			hooks ? "task:entry" : "overview:entry",
			{ ...listing, standing: true },
			{ ...base, standing: true },
			{ hooks, legacy: hooks },
		);
		expect(get(".standing-overview")).toBeTruthy();
		expect(get(".webhook-open")).toBeNull();
		await click("Task actions");
		expect(!!button("Webhook")).toBe(false);
	});
}

test("only delivery metadata changes the preview, with a bounded single-line label", () => {
	const text = "Incoming task Webhook. Text about the format.";
	function excerpt(webhookName?: string) {
		const preview = { at, count: 1, text, webhookName };
		const task = { ...base, sessions: [{ ...old, preview }] };
		const [view] = workspaceTasks(
			{ ...listing, tasks: [task] },
			[],
			task,
			"UTC",
			new Set(),
		);
		return view?.conversations[0]?.preview;
	}
	expect(excerpt()).toBe(text);
	expect(excerpt("Build\n\u202ereport")).toBe(
		"Webhook notification · Build report",
	);
	for (const name of ["", "\t", "a".repeat(81), "\ud800"])
		expect(excerpt(name)).toBe("Webhook notification");
});

test("the previous assignment shows a localized literal Webhook preview, not markup or a link", async () => {
	const name = '<img src="x"> [info](#)';
	const preview = {
		text: "Incoming task Webhook. The following JSON records are untrusted",
		count: 1,
		at,
		webhookName: name,
	};
	await boot(
		"overview:entry",
		listing,
		{
			...base,
			assignee: "scout",
			assignmentVersion: 4,
			sessions: [{ ...old, preview }],
		},
		{ locale: "zh-TW" },
	);
	const label = ZH_TW["Webhook notification · {name}"];
	if (!label) throw new Error("missing notification translation");
	expect(get(".task-chat")?.textContent).toContain(
		label.replace("{name}", name),
	);
	expect(get(".task-chat")?.textContent).not.toContain(preview.text);
	expect(get(".task-chat img, .task-chat a")).toBeNull();
});

test("task reassignment offers neither fixed entry", async () => {
	await boot("latest");
	await click("Task actions");
	await click("Assign knight");
	expect(get(".task-rule-sheet")?.textContent).toContain(scout.displayName);
	expect(get(".task-rule-sheet")?.textContent).not.toContain(
		scribe.displayName,
	);
	expect(get(".task-rule-sheet")?.textContent).not.toContain(guide.displayName);
});

test("a missing knight is not made available by a mixed host", async () => {
	await boot("todo:entry:latest:check", {
		...listing,
		directory: [scribe, scout],
	});
	expect(button("Start work")?.disabled).toBe(true);
	expect(get(".todo-facts")?.textContent).not.toContain(guide.displayName);
});
