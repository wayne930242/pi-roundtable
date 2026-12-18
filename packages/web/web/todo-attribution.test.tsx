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
import type {
	ConfigView,
	TaskSummaryView,
	TaskTodoAssignmentView,
	TaskTodoView,
} from "../src/api-types.ts";
import { TodoPane } from "./components/todo-pane.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { taskRequest } from "./lib/api.ts";
import type { TodoLink } from "./lib/campaign-link.ts";
import { ConfigContext } from "./lib/config.ts";
import { when } from "./lib/format.ts";
import { loadBuiltInMessages, translate as t } from "./lib/messages.ts";
import type { TaskGrant } from "./lib/task-board-reads.ts";
import { HandoffContext } from "./lib/work-handoff.ts";

const at = "2026-12-15T00:30:00Z";
const session = {
	taskId: "book",
	conversationId: "first",
	agent: "scribe",
	assignmentVersion: 1,
	createdAt: at,
};
const task: TaskSummaryView = {
	id: "book",
	title: "Manuscripts",
	status: "open",
	version: 2,
	assignmentVersion: 1,
	assignee: "scribe",
	standing: true,
	createdAt: at,
	updatedAt: at,
	description: "",
	progress: "",
	handoff: "",
	sessions: [session],
};
const initial: TaskTodoAssignmentView = {
	assignmentVersion: 1,
	at,
	actor: { kind: "coordinator", agent: "guide" },
	previousAssignee: null,
	assignee: "scribe",
};
const latest: TaskTodoAssignmentView = {
	assignmentVersion: 4,
	at: "2026-12-18T00:30:00Z",
	actor: { kind: "owner" },
	previousAssignee: "scribe",
	assignee: "knight",
};
const base: TaskTodoView = {
	id: "source",
	title: "Check sources",
	createdBy: initial.actor,
	createdAt: at,
	assignee: latest.assignee,
	version: 5,
	assignmentVersion: 4,
	progress: { status: "pending" },
	dependencies: [],
	unmetDependencies: 0,
	threadId: null,
	result: null,
	completedAt: null,
};
const board = "/api/tasks/book/campaigns/first/todos";
const completed = "/api/tasks/book/completed-todos";
const campaign = {
	kind: "campaign",
	taskId: "book",
	conversationId: "first",
	id: "source",
} as const;
const list = { kind: "completed", taskId: "book" } as const;
const result = { ...list, id: "source" };
const grant: TaskGrant = {
	active: () => true,
	connected: true,
	connects: 1,
	access: (path, signal) => taskRequest("owner", path, { signal }),
};
const rules = [
	{ name: "guide", displayName: "Guide" },
	{ name: "scribe", displayName: "Scribe" },
	{ name: "knight", displayName: "Gawain" },
];
let page: TestPage;
let restore: () => void;
let entry: TaskTodoView;
let override: (
	path: string,
	query: URLSearchParams,
) => Response | Promise<Response> | undefined;
const reads: URL[] = [];
const historyReads = () =>
	reads.filter((u) => u.pathname.endsWith("/assignments"));
const get = (selector: string) => page.container.querySelector(selector);
const text = () => page.container.textContent;
const history = () => get('[aria-label="Assignment history"]')?.textContent;
const more = () =>
	[...page.container.querySelectorAll("button")].find(
		(el) => el.textContent.trim() === "Load earlier assignments",
	);
const json = (value: unknown, status = 200) => Response.json(value, { status });
const cursor = "older + private&/=";
const firstPage = { assignments: [latest], more: true, cursor };
const lastPage = { assignments: [initial], more: false };

beforeAll(async () => {
	page = await openPage();
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});
afterEach(async () => {
	await page.render(null);
	await loadBuiltInMessages(undefined);
	restore();
});
beforeEach(() => {
	entry = base;
	reads.length = 0;
	override = () => undefined;
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname;
		if (
			new Headers(init?.headers).get("x-task-principal") !== "owner" ||
			init?.method === "POST"
		)
			return json({}, 403);
		reads.push(url);
		const response = override(path, url.searchParams);
		if (response) return response;
		if (path === "/api/tasks/book/campaign-history/first")
			return json({
				...session,
				startedAt: at,
				number: 1,
				total: 1,
				closed: false,
				closing: null,
				preview: "",
				title: task.title,
			});
		const done = {
			...entry,
			result: "Seven checked",
			completedAt: latest.at,
			completedBy: "knight",
			sourceConversationId: "first",
			sourceNumber: 1,
			completionConversationId: null,
			completionNumber: null,
		};
		if (path === completed)
			return json({
				todos: [done, { ...done, id: "other" }],
				total: 2,
				more: false,
			});
		if (path === `${completed}/source`) return json(done);
		if (path === `${board}/source` || path === "/api/tasks/book/todos/source")
			return json(entry);
		if (path.endsWith("/discussion"))
			return json({ threadId: null, comments: [], more: false });
		if (path.endsWith("/assignments"))
			return json(
				url.searchParams.get("cursor") === cursor ? lastPage : firstPage,
			);
		return json({}, 404);
	}) as typeof fetch);
	restore = () => mock.mockRestore();
});
async function show(link: TodoLink, phone = false) {
	await page.render(
		<ConfigContext value={partial<ConfigView>({ timeZone: "UTC", panes: [] })}>
			<HandoffContext
				value={{ rules, phone, todos: true, writes: partial({}) }}
			>
				<TodoPane
					link={link}
					task={task}
					grant={grant}
					cause={{}}
					action={() => {}}
				/>
			</HandoffContext>
		</ConfigContext>,
	);
}

for (const phone of [false, true]) {
	for (const link of [campaign, result]) {
		test(`${phone ? "phone" : "desktop"} ${link.kind}: creator and paged assignments are not comments`, async () => {
			if (link === result) {
				await show(list, phone);
				expect(historyReads()).toHaveLength(0);
				expect(text()).not.toContain("Guide");
			}
			await show(link, phone);
			const summary =
				link === result
					? ".todo-result-summary"
					: phone
						? ".todo-facts"
						: ".todo-heading";
			expect(get(summary)?.textContent).toContain("Created by Guide");
			if (link === result)
				expect(text()).toContain("Result recorded by Gawain");
			expect(historyReads().map((u) => u.pathname)).toEqual([
				`${link === result ? completed : board}/source/assignments`,
			]);
			expect(history()).toContain(
				"You reassigned this to-do from Scribe to Gawain",
			);
			expect(history()).not.toContain("Guide");
			expect(get(".todo-discussion")?.textContent).toContain("Discussion 0");
			expect(get(".todo-discussion .campaign-message")).toBeNull();
			await page.click(more() ?? null);
			expect(historyReads().at(-1)?.searchParams.get("cursor")).toBe(cursor);
			expect(history()).toContain("Guide assigned this to-do to Scribe");
			expect(history()?.indexOf("You")).toBeLessThan(
				history()?.indexOf("Guide") ?? -1,
			);
			expect(more()).toBeUndefined();
		});
	}
}

test("standing board uses the actual worker, not the current coordinator or assignee", async () => {
	await loadBuiltInMessages("zh-TW");
	entry = { ...base, createdBy: { kind: "worker", agent: "former" } };
	await show({ kind: "standing", taskId: "book", id: "source" }, true);
	expect(text()).not.toContain("Created by");
	expect(text()).toContain(
		t("Created by {name} · {date}", { name: "former", date: when(at, "UTC") }),
	);
	expect(text()).toContain(
		t(
			"{name} reassigned this to-do from {previous} to {assignee} without waking them.",
			{ name: t("You"), previous: "Scribe", assignee: "Gawain" },
		),
	);
	expect(historyReads().map((u) => u.pathname)).toEqual([
		"/api/tasks/book/todos/source/assignments",
	]);
});

test("only a successful empty history reports no records; never invent a legacy creator", async () => {
	entry = { ...base, createdBy: null };
	override = (path) =>
		path.endsWith("/assignments")
			? json({ assignments: [], more: false })
			: undefined;
	await show(campaign);
	expect(text()).toContain("Created ");
	expect(text()).not.toContain("Created by");
	expect(history()).toContain("No assignments recorded.");
});

test("an unsupported history is unavailable, not empty, and does not replace the authorized item", async () => {
	entry = { ...base, createdBy: { kind: "owner" } };
	override = (path) =>
		path.endsWith("/assignments") ? json({}, 404) : undefined;
	await show(campaign);
	expect(text()).toContain("Created by You");
	expect(history()).toContain("Assignment history unavailable.");
	expect(text()).not.toContain("No assignments recorded.");
	expect(text()).toContain("Start work");
});

test("denied or duplicate continuation clears the entire private history", async () => {
	for (const reply of [
		json({}, 404),
		json({ assignments: [latest], more: false }),
	]) {
		override = (path, q) =>
			path.endsWith("/assignments") && q.has("cursor") ? reply : undefined;
		await show(result, true);
		expect(history()).toContain("Scribe");
		await page.click(more() ?? null);
		expect(history()).toContain("Assignment history unavailable.");
		expect(history()).not.toContain("Scribe");
		expect(more()).toBeUndefined();
	}
});

test("denied discussion never opens history; late history cannot return after a denial", async () => {
	const delayed = Promise.withResolvers<Response>();
	override = (path) =>
		path.endsWith("/assignments") ? delayed.promise : undefined;
	await show(result, true);
	expect(historyReads()).toHaveLength(1);
	override = (path) =>
		path.endsWith("/discussion") ? json({}, 404) : undefined;
	await show(result, true);
	await page.act(() => delayed.resolve(json(firstPage)));
	expect(text()).not.toContain("Guide");
	expect(text()).not.toContain("Scribe");
	expect(historyReads()).toHaveLength(1);
});
