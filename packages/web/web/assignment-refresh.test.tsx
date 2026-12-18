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
import { loadBuiltInMessages } from "./lib/messages.ts";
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
const task = partial<TaskSummaryView>({
	id: "book",
	title: "Book",
	standing: true,
	status: "open",
	assignee: "scribe",
	assignmentVersion: 1,
	sessions: [session],
});
const standing = { kind: "standing", taskId: "book", id: "sources" } as const;
const campaign = {
	...standing,
	kind: "campaign",
	conversationId: "first",
} as const;
const completed = { ...standing, kind: "completed" } as const;
const latest: TaskTodoAssignmentView = {
	assignmentVersion: 5,
	actor: { kind: "owner" },
	assignee: "editor",
	previousAssignee: "reader",
	at,
};
const earlier = {
	...latest,
	assignmentVersion: 2,
	assignee: "reader",
	previousAssignee: "scribe",
};
const oldest = {
	...latest,
	assignmentVersion: 1,
	assignee: "scribe",
	previousAssignee: null,
	actor: { kind: "worker", agent: "author" },
};
const base: TaskTodoView = {
	id: "sources",
	title: "Check sources",
	assignee: latest.assignee,
	assignmentVersion: latest.assignmentVersion,
	version: 6,
	createdBy: null,
	createdAt: at,
	threadId: null,
	progress: { status: "pending" },
	dependencies: [],
	unmetDependencies: 0,
	result: null,
	completedAt: null,
};
const first = { assignments: [latest], more: true, cursor: "earlier" };
const middle = { assignments: [earlier], more: true, cursor: "oldest" };
const last = { assignments: [oldest], more: false };
const login = (owner: string): TaskGrant => ({
	connected: true,
	connects: 1,
	active: () => true,
	access: (path, signal) => taskRequest(owner, path, { signal }),
});
const grant = login("owner");
let page: TestPage;
let restore: () => void;
let item: TaskTodoView;
let denied: boolean;
let reply: (cursor: string | null) => Response | Promise<Response> | undefined;
const reads: { owner: string | null; path: string; cursor: string | null }[] =
	[];
const history = () => page.container.querySelector(".todo-assignments");
const more = () => page.click(history()?.querySelector("button") ?? null);
const cursors = () => reads.map((r) => r.cursor);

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
	item = base;
	denied = false;
	reads.length = 0;
	reply = () => undefined;
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const url = new URL(String(input), "http://localhost/");
		const path = url.pathname;
		if (path.endsWith("/assignments")) {
			const cursor = url.searchParams.get("cursor");
			const owner = new Headers(init?.headers).get("x-task-principal");
			reads.push({ owner, path, cursor });
			return (
				reply(cursor) ??
				Response.json(
					cursor === "oldest" ? last : cursor === "earlier" ? middle : first,
				)
			);
		}
		if (path.endsWith("/discussion"))
			return denied
				? Response.json({}, { status: 404 })
				: Response.json({ threadId: null, comments: [], more: false });
		if (path.endsWith("/campaign-history/first"))
			return Response.json({
				...session,
				number: 1,
				total: 1,
				startedAt: at,
				closed: false,
				closing: null,
				preview: "",
			});
		if (path.endsWith("/completed-todos/sources"))
			return Response.json({
				...item,
				result: "Checked",
				completedAt: at,
				completedBy: "editor",
				sourceConversationId: "first",
				sourceNumber: 1,
				completionConversationId: null,
				completionNumber: null,
			});
		if (path.endsWith("/todos/sources")) return Response.json(item);
		return Response.json({}, { status: 404 });
	}) as typeof fetch);
	restore = () => mock.mockRestore();
});

// A new cause is the live board's invalidation. The detail and discussion
// must be read again even when assignment history needs no new request.
async function refresh(link: TodoLink = standing, current = grant) {
	await page.render(
		<ConfigContext value={partial<ConfigView>({ timeZone: "UTC", panes: [] })}>
			<HandoffContext
				value={{ rules: [], phone: true, todos: true, writes: partial({}) }}
			>
				<TodoPane
					task={task}
					link={link}
					grant={current}
					cause={{}}
					action={() => {}}
				/>
			</HandoffContext>
		</ConfigContext>,
	);
}

for (const link of [standing, campaign, completed]) {
	test(`${link.kind}: live refresh keeps expanded rows and their next cursor`, async () => {
		await refresh(link);
		await more();
		const row = history()?.querySelector("li:last-child");
		expect(row?.textContent).toContain("from scribe to reader");
		item = { ...base, version: 7, title: "Updated sources" };
		await refresh({ ...link });
		expect(page.container.textContent).toContain(item.title);
		expect(row?.isConnected).toBe(true);
		expect(cursors()).toEqual([null, "earlier"]);
		await more();
		await refresh(link);
		expect(history()?.textContent).toContain("author assigned");
		expect(cursors()).toEqual([null, "earlier", "oldest"]);
	});
}

test("a continuation still belongs to the same assignment after a progress update", async () => {
	const pending = Promise.withResolvers<Response>();
	reply = (cursor) => (cursor ? pending.promise : undefined);
	await refresh();
	await more();
	item = {
		...base,
		version: 7,
		progress: { status: "working", text: "Reading" },
	};
	await refresh();
	await page.act(() => pending.resolve(Response.json(middle)));
	expect(history()?.textContent).toContain("from scribe to reader");
	expect(cursors()).toEqual([null, "earlier"]);
});

for (const change of ["version", "assignee", "login", "path", "denial"]) {
	test(`${change}: discard prior rows, depth and a late continuation`, async () => {
		const pending = Promise.withResolvers<Response>();
		await refresh();
		await more();
		reply = () => pending.promise;
		await more();
		if (change === "version") item = { ...base, assignmentVersion: 6 };
		if (change === "assignee") item = { ...base, assignee: "binder" };
		denied = change === "denial";
		const next = {
			...latest,
			assignmentVersion: item.assignmentVersion,
			assignee: item.assignee,
			actor: { kind: "worker", agent: "new-actor" },
		};
		reply = () => Response.json({ ...first, assignments: [next] });
		await refresh(
			change === "path" ? campaign : standing,
			change === "login" ? login("other") : grant,
		);
		await page.act(() => pending.resolve(Response.json(last)));
		if (denied) {
			expect(history()).toBeNull();
			expect(cursors()).toEqual([null, "earlier", "oldest"]);
			denied = false;
			await refresh();
		}
		expect(history()?.textContent).toContain("new-actor reassigned");
		expect(history()?.textContent).not.toContain("scribe");
		expect(history()?.textContent).not.toContain("author");
		expect(cursors()).toEqual([null, "earlier", "oldest", null]);
		expect(reads.at(-1)?.owner).toBe(change === "login" ? "other" : "owner");
		expect(reads.at(-1)?.path).toBe(
			change === "path"
				? "/api/tasks/book/campaigns/first/todos/sources/assignments"
				: "/api/tasks/book/todos/sources/assignments",
		);
	});
}

test("reject a page for the previous assignment; retry only on a new authorized receipt", async () => {
	await refresh();
	await more();
	item = { ...base, assignee: "binder", assignmentVersion: 6 };
	await refresh();
	expect(history()?.textContent).toBe("Assignment history unavailable.");
	reply = () =>
		Response.json({
			...first,
			assignments: [{ ...latest, assignee: "binder", assignmentVersion: 6 }],
		});
	await refresh();
	expect(history()?.textContent).toContain("to binder");
	expect(cursors()).toEqual([null, "earlier", null, null]);
});

test("Taiwan assignment wording keeps names next to the surrounding text", async () => {
	await loadBuiltInMessages("zh-TW");
	await refresh();
	await more();
	await more();
	const rows = [...(history()?.querySelectorAll("li") ?? [])];
	expect(rows).toHaveLength(3);
	for (const row of rows)
		expect(row.textContent).not.toMatch(/ (reader|editor|scribe)|scribe /);
});
