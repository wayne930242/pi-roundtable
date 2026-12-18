import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { APP_PROTOCOL_VERSION, type TaskDetailView } from "../src/api-types.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate, setRouting, useRoute } from "./lib/router.ts";
import { useWorkNavigation, WorkContext } from "./lib/work-return.ts";
import TaskBoardPage from "./pages/task-board.tsx";
import { draftOverview } from "./standing-draft-fixture.ts";
import { config, viewport } from "./workspace-fixture.tsx";

const root = "api/tasks/entry";
const description =
	"  Latest **document**\n\nReferences\nfile.md\n\nDeliverable\nA table\n";
const review = "a".repeat(64);
const draft = {
	id: "entry",
	title: "private title",
	version: 4,
	assignmentVersion: 3,
	assignee: "scribe",
	status: "open",
	standing: true,
	nextRun: null,
	description,
	work: {},
	createdAt: "2026-10-12T01:00:00Z",
	updatedAt: "2026-10-12T01:00:00Z",
	history: [],
	sessions: [],
	progress: "",
	handoff: "",
} satisfies TaskDetailView;
const rules = [
	{ name: "scribe", displayName: "Scribe" },
	{ name: "guide", displayName: "Guide" },
];
let task: TaskDetailView;
let page: TestPage;
let restore: () => void;
const posts: { path: string; body: unknown }[] = [];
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
async function boot(changed = true, width = 1440, pending?: Promise<Response>) {
	viewport(width);
	window.history.replaceState(null, "", "/app/tasks/task%3Aentry");
	store.dispatch({
		type: "ready",
		principal: "owner",
		name: "Owner",
		protocol: APP_PROTOCOL_VERSION,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
	task = { ...draft, ...(changed && { standingReview: review }) };
	posts.length = 0;
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = String(input);
		if (init?.method === "POST") {
			const body = JSON.parse(String(init.body));
			posts.push({ path, body });
			if (pending && path === `${root}/start`) return pending;
			if (path.endsWith("/stop")) return Response.json({ stopped: true });
			if (path === root && body.change.kind === "assign") {
				task = {
					...task,
					version: task.version + 1,
					assignmentVersion: task.version + 1,
					assignee: body.change.agent,
					standingReview: review,
				};
				return Response.json(task);
			}
			if (path === root && body.change.kind === "edit") {
				task = {
					...task,
					version: 5,
					description: body.change.description,
					standingReview: review,
				};
				return Response.json(task);
			}
			return Response.json({}, { status: 409 });
		}
		if (path === root) return Response.json(task);
		if (path === `${root}/standing`)
			return Response.json(draftOverview(changed ? "Earlier" : description));
		if (path.startsWith("api/tasks?"))
			return Response.json({
				tasks: [task],
				rules,
				more: false,
				standing: true,
			});
		if (path === "api/tasks/status") return Response.json({ cards: [] });
		for (const session of task.sessions)
			if (
				path.startsWith(`${root}/sessions/${session.conversationId}/history?`)
			)
				return Response.json({ session, messages: [] });
		return Response.json({ entries: [], more: false });
	}) as typeof fetch);
	restore = () => fetcher.mockRestore();
	await page.render(<Board />);
	if (!pending) await enterDraft();
}
const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(b) => b.textContent.trim() === label,
	) ?? null;
const click = (label: string) => page.click(button(label));
async function enterDraft() {
	await click("Continue manually");
	expect(posts).toEqual([]);
}
const confirm = "Confirm and start";
const submission = (version: number) => ({
	path: `${root}/start`,
	body: { version, assignmentVersion: 3, requestId: expect.any(String) },
});

test("an unassigned standing draft reopens for assignment before first-start confirmation", async () => {
	const choose = (name: string) =>
		page.act(() => {
			const select = page.container.querySelector<HTMLSelectElement>(
				".handoff-editor select",
			);
			if (!select) throw Error("Missing recipient");
			select.value = name;
			select.dispatchEvent(new Event("change", { bubbles: true }));
		});
	await boot(false);
	await choose("");
	await click("Save draft");
	expect(posts).toEqual([
		{
			path: root,
			body: { version: 4, change: { kind: "assign", agent: null } },
		},
	]);
	await click("Cancel");
	expect(button("Continue manually")).not.toBeNull();
	await click("Continue manually");
	expect(button("Start")?.disabled).toBeTrue();
	expect(posts).toHaveLength(1);
	await choose("guide");
	await click("Start");
	expect(posts.slice(1)).toEqual([
		{
			path: root,
			body: { version: 5, change: { kind: "assign", agent: "guide" } },
		},
	]);
	expect(page.container.querySelector(".branch-notice")?.textContent).toContain(
		"Guide · guide",
	);
	await click(confirm);
	expect(posts.slice(2)).toEqual([
		{
			path: `${root}/start`,
			body: {
				version: 6,
				assignmentVersion: 6,
				requestId: expect.any(String),
				confirmStandingOnce: review,
			},
		},
	]);
});

test("an unchanged standing handoff still starts immediately", async () => {
	await boot(false);
	await click("Start");
	expect(posts).toEqual([submission(4)]);
});
for (const width of [390, 1440])
	test(`at ${width}, Start only shows the exact document and current knight; only a new click confirms`, async () => {
		await boot(true, width);
		const start = button("Start");
		await page.click(start);
		await page.click(start);
		expect(posts).toEqual([]);
		const notice = page.container.querySelector(
			".handoff-editor .branch-notice",
		);
		expect(notice?.querySelector("pre")?.textContent).toBe(description);
		expect(notice?.textContent).toContain("Scribe · scribe");
		expect(notice?.textContent).toContain("only this handoff");
		const approval = button(confirm);
		await page.click(approval);
		await page.click(approval);
		expect(posts).toEqual([
			{
				...submission(4),
				body: { ...submission(4).body, confirmStandingOnce: review },
			},
		]);
	});
for (const route of [
	"scheduled",
	"overview",
	"empty overview",
	"overview without sibling",
])
	for (const changed of [true, false])
		test(`manual opening from ${route} follows only its own Stop target (changed: ${changed})`, async () => {
			const pending = Promise.withResolvers<Response>();
			await boot(changed, 1440, pending.promise);
			const scheduled = {
				taskId: task.id,
				agent: "scribe",
				assignmentVersion: 3,
				conversationId: "scheduled",
				createdAt: task.createdAt,
			};
			const manual = { ...scheduled, conversationId: "manual" };
			const prior = route === "empty overview" ? [] : [scheduled];
			task = { ...task, sessions: prior };
			await page.act(() => tapFrame({ type: "changed" }));
			if (route === "scheduled")
				await page.act(() => navigate("tasks", "scheduled"));
			else await enterDraft();
			await click("Start");
			if (changed) await click(confirm);
			expect(posts[0]?.path).toBe(`${root}/start`);
			try {
				task = {
					...task,
					version: 5,
					standingReview: undefined,
					sessions: [
						...prior,
						manual,
						...(route === "overview without sibling"
							? []
							: [{ ...scheduled, conversationId: "later" }]),
					],
					work: { initial: { ...manual, version: 4, document: description } },
				};
				await page.act(() => tapFrame({ type: "changed" }));
				expect(window.location.pathname).toBe("/app/tasks/manual");
				await click("Stop");
				expect(posts[1]).toEqual({
					path: `${root}/sessions/manual/stop`,
					body: {
						assignmentVersion: 3,
						requestId: (posts[0]?.body as { requestId: string } | undefined)
							?.requestId,
					},
				});
			} finally {
				await page.act(() =>
					pending.resolve(
						Response.json({ session: manual, version: 5, status: "stopped" }),
					),
				);
			}
		});
test("a scheduled conversation does not consume the standing draft's first manual start", async () => {
	await boot();
	task = {
		...task,
		version: 5,
		sessions: [
			{
				taskId: task.id,
				agent: "scribe",
				assignmentVersion: 3,
				conversationId: "scheduled",
				createdAt: task.createdAt,
			},
		],
	};
	await page.act(() => tapFrame({ type: "changed" }));
	await click("Start");
	expect(posts).toEqual([]);
	await click(confirm);
	expect(posts).toEqual([
		{
			...submission(5),
			body: { ...submission(5).body, confirmStandingOnce: review },
		},
	]);
});
test("a live revision change detaches the approval button; the replacement needs its own review", async () => {
	await boot();
	await click("Start");
	expect(posts).toEqual([]);
	const stale = button(confirm);
	task = {
		...draft,
		version: 5,
		assignmentVersion: 5,
		assignee: "guide",
		description: "Replacement",
		standingReview: "b".repeat(64),
	};
	await page.act(() => tapFrame({ type: "changed" }));
	await page.click(stale);
	expect(button(confirm) === null).toBeTrue();
	expect(posts).toEqual([]);
	await click("Start");
	expect(page.container.querySelector(".branch-notice")?.textContent).toContain(
		"Guide · guide",
	);
	expect(page.container.querySelector(".branch-notice pre")?.textContent).toBe(
		"Replacement",
	);
	expect(posts).toEqual([]);
});
test("an edit saved by Start cannot piggyback on the earlier standing decision", async () => {
	await boot(false);
	const field = page.container.querySelector(
		".handoff-editor textarea[name=document]",
	);
	if (!field) throw Error("Missing editor");
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(field),
			"value",
		)?.set?.call(field, "New instructions");
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await click("Start");
	expect(posts.map((p) => p.path)).toEqual([root]);
	expect(page.container.querySelector(".branch-notice pre")?.textContent).toBe(
		task.description,
	);
	await click(confirm);
	expect(posts[1]).toEqual({
		...submission(5),
		body: { ...submission(5).body, confirmStandingOnce: review },
	});
});
