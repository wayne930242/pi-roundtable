import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test";
import {
	APP_PROTOCOL_VERSION,
	type StandingRequestView,
	type TaskDetailView,
} from "../src/api-types.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate, setRouting, useRoute } from "./lib/router.ts";
import { useWorkNavigation, WorkContext } from "./lib/work-return.ts";
import TaskBoardPage from "./pages/task-board.tsx";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-10-12T01:00:00Z";
const session = {
	conversationId: "first",
	taskId: "audit",
	assignmentVersion: 1,
	agent: "scribe",
	createdAt: at,
};
const task: TaskDetailView = {
	id: session.taskId,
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
	sessions: [session],
};
const campaign = {
	...session,
	number: 1,
	closed: false,
	startedAt: at,
	title: task.title,
	preview: "",
};
const owner = (cid?: string): StandingRequestView => ({
	id: "late",
	taskId: task.id,
	agent: null,
	conversationId: cid ?? null,
	reason: null,
	suggestedSchedule: null,
	futureWork: null,
	createdAt: at,
	status: "pending",
	version: 1,
	decidedAt: null,
});
const knight: StandingRequestView = {
	...owner(),
	id: "other",
	agent: "scribe",
	conversationId: "first",
	reason: "Repeated",
	suggestedSchedule: "Friday",
	futureWork: "Check every draft",
};
const request = "Request standing task";
const retry = "Retry request";
const missing = "No matching request was found.";
const overview = "task:audit";
const thread = "campaigns:audit:first";
const root = "api/tasks/audit";
const list = `${root}/standing/requests`;
const exact = `${list}/late`;
const posts: { path: string; body: Record<string, unknown> }[] = [];
let page: TestPage;
let restore: () => void;
let row: StandingRequestView | undefined;
let nextRead: Promise<Response> | undefined;
const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(b) => b.textContent.trim() === label,
	);
const click = (label: string) => page.click(button(label) ?? null);
const refresh = () => page.act(() => tapFrame({ type: "changed" }));
const ready = (principal: string) =>
	store.dispatch({
		type: "ready",
		principal,
		name: principal,
		protocol: APP_PROTOCOL_VERSION,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
function Board() {
	const route = useRoute();
	const visit = useWorkNavigation(true, route);
	return (
		<ConfigContext.Provider
			value={{ title: "Work", timeZone: "Asia/Taipei", panes: ["rooms"] }}
		>
			<WorkContext.Provider value={visit}>
				<TaskBoardPage routeKey={route.key} />
			</WorkContext.Provider>
		</ConfigContext.Provider>
	);
}
beforeAll(async () => {
	page = await openPage();
	setRouting("/app");
	viewport(1440);
	await loadKit();
});
beforeEach(() => {
	posts.length = 0;
	row = nextRead = undefined;
	ready("owner");
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = new URL(String(input), "http://localhost/").pathname.slice(1);
		const json = (body: unknown) => Response.json(body);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			if (path === `${exact}/cancel` && row) {
				row = { ...row, status: "cancelled", version: 2, decidedAt: at };
				return json(row);
			}
			throw new Error("Lost reply");
		}
		if (path === "api/tasks")
			return json({
				tasks: [task],
				more: false,
				campaigns: true,
				todos: true,
				standing: true,
				rules: [{ name: "scribe", displayName: "Writer" }],
			});
		if (path === "api/tasks/status") return json({ cards: [] });
		if (path === root) return json(task);
		if (path === list) {
			const held = nextRead;
			nextRead = undefined;
			return held ?? json({ requests: row ? [row] : [], more: false });
		}
		if (path === exact) return json(row);
		if (path === `${root}/campaign-history`)
			return json({ campaigns: [campaign], total: 1, matches: 1, more: false });
		if (path === `${root}/campaign-history/first`)
			return json({ ...campaign, total: 1, closing: null });
		if (path === `${root}/sessions/first/history`)
			return json({ session, messages: [] });
		if (path === `${root}/campaigns/first/todos`)
			return json({ todos: [], total: 0, more: false });
		return json({ entries: [], more: false });
	}) as typeof fetch);
	restore = () => mock.mockRestore();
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
async function boot(key = overview) {
	window.history.replaceState(
		null,
		"",
		`/app/tasks/${encodeURIComponent(key)}`,
	);
	await page.render(<Board />);
}
async function loseAndCheck() {
	await click(request);
	await click("Check decision");
	expect(page.container.textContent).toContain(missing);
	expect(button(retry)?.disabled).toBe(false);
}

for (const cid of [undefined, "first"])
	test(`${cid ?? "unbound"}: refresh finds the original, then cancel allows one fresh initiation`, async () => {
		await boot(cid ? thread : overview);
		await loseAndCheck();
		row = owner(cid);
		await refresh();
		const staleNotice = page.container.textContent.includes(missing);
		expect(posts).toHaveLength(1);
		await click("Cancel request");
		expect(posts).toHaveLength(2);
		expect(posts[1]).toEqual({ path: `${exact}/cancel`, body: { version: 1 } });
		const next = button(request) ?? button(retry);
		await page.click(next ?? null);
		expect(posts).toHaveLength(3);
		expect(posts[2]).toEqual({
			path: list,
			body: {
				requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
				...(cid && { conversationId: cid }),
			},
		});
		expect({
			staleNotice,
			action: next?.textContent.trim(),
			reused: posts[2]?.body.requestId === posts[0]?.body.requestId,
		}).toEqual({ staleNotice: false, action: request, reused: false });
	});

test("a knight or an unbound owner request cannot retire a campaign retry", async () => {
	await boot(thread);
	await loseAndCheck();
	for (row of [knight, owner()]) {
		await refresh();
		expect(page.container.textContent).toContain(missing);
	}
	row = undefined;
	await refresh();
	await click(retry);
	expect(posts).toHaveLength(2);
	expect(posts[1]).toEqual(posts[0]);
});

test("a knight appearing during retry validation blocks the POST without spending the owner key", async () => {
	await boot(thread);
	await loseAndCheck();
	row = knight;
	await click(retry);
	expect(posts).toHaveLength(1);
	expect(button("Keep as a regular task")?.disabled).toBe(false);
	row = undefined;
	await refresh();
	expect(button(retry)?.disabled).toBe(false);
	await click(retry);
	expect(posts[1]).toEqual(posts[0]);
});

async function holdRefresh() {
	const held = Promise.withResolvers<Response>();
	nextRead = held.promise;
	await refresh();
	expect(nextRead).toBeUndefined();
	return () =>
		page.act(() =>
			held.resolve(Response.json({ requests: [owner()], more: false })),
		);
}

test("an inbox read that predates the latest manual check cannot consume the renewed retry", async () => {
	await boot();
	await loseAndCheck();
	await click(retry);
	const release = await holdRefresh();
	await click("Check decision");
	await release();
	expect(page.container.textContent).toContain(missing);
	await click(retry);
	expect(posts).toHaveLength(3);
	expect(posts[2]).toEqual(posts[0]);
});

test("a previous login’s late read cannot consume the new owner’s recovery", async () => {
	await boot();
	await loseAndCheck();
	const release = await holdRefresh();
	await page.act(() => ready("another"));
	await loseAndCheck();
	await release();
	expect(page.container.textContent).toContain(missing);
	await click(retry);
	expect(posts).toHaveLength(3);
	expect(posts[1]).not.toEqual(posts[0]);
	expect(posts[2]).toEqual(posts[1]);
});

test("retiring the overview retry leaves a different campaign’s UUID intact", async () => {
	await boot(thread);
	await loseAndCheck();
	await page.act(() => navigate("tasks", overview));
	await loseAndCheck();
	row = owner();
	await refresh();
	await click("Cancel request");
	await page.act(() => navigate("tasks", thread));
	await click(retry);
	expect(posts).toHaveLength(4);
	expect(posts[3]).toEqual(posts[0]);
});
