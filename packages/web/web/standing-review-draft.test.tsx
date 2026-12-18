import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import {
	APP_PROTOCOL_VERSION,
	type ConfigView,
	type TaskDetailView,
} from "../src/api-types.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { loadKit } from "./lib/kit.ts";
import { setRouting, useRoute } from "./lib/router.ts";
import { useWorkNavigation, WorkContext } from "./lib/work-return.ts";
import TaskBoardPage from "./pages/task-board.tsx";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-10-12T01:00:00Z";
const config: ConfigView = {
	title: "Work",
	timeZone: "Asia/Taipei",
	mountPath: "/app",
	panes: ["rooms"],
	app: {
		protocol: "test",
		surface: "app",
		openCoordinator: true,
		taskWorkspace: true,
	},
};
const task: TaskDetailView = {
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
	sessions: [],
	standingPending: true,
};
const monthly = { kind: "monthly-last-weekday", weekday: "fri", time: "16:00" };
const once = {
	kind: "once",
	date: "2099-06-01",
	time: "08:15",
	instant: "2099-06-01T00:15:00.000Z",
};
const weekly = { kind: "weekly", weekdays: ["fri", "mon"], time: "08:30" };
const every = {
	kind: "every",
	everyDays: 2,
	startDate: "2099-01-01",
	time: "12:00",
};
const proposal = {
	assignee: "proof",
	schedules: [monthly, once, weekly, every],
};
const list = "tasks/audit/standing/requests";
const exact = `${list}/proposal`;
const confirm = "Confirm standing task";
const open = "Review and confirm";
const posts: { path: string; body: unknown }[] = [];
let page: TestPage;
let restore: () => void;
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
const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(b) =>
			b.textContent.trim() === label || b.getAttribute("aria-label") === label,
	);
const click = (label: string) => page.click(button(label) ?? null);
const field = (name: string, i = 0) => {
	const el = page.container.querySelectorAll<
		HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
	>(`[name="standing-${name}"]`)[i];
	if (!el) throw new Error(`Missing ${name}`);
	return el;
};
async function fill(name: string, value: string, i = 0) {
	const el = field(name, i);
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
async function boot(settings: object, width = 1440) {
	posts.length = 0;
	viewport(width);
	window.history.replaceState(null, "", "/app/tasks/task%3Aaudit");
	store.dispatch({
		type: "ready",
		principal: "owner",
		name: "Owner",
		protocol: APP_PROTOCOL_VERSION,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
	const review = {
		agent: "guide",
		taskVersion: 4,
		duplicateCheck: "No merge",
		document: "Draft duties",
		...settings,
	};
	const request = {
		id: "proposal",
		taskId: "audit",
		conversationId: "past",
		agent: "scribe",
		reason: "Repeated",
		suggestedSchedule: "Tuesday at noon",
		futureWork: "Another audit",
		createdAt: at,
		status: "pending",
		version: 2,
		decidedAt: null,
		review,
	};
	let spent = false;
	const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
		input,
		init,
	) => {
		const path = new URL(String(input), "http://localhost/").pathname.slice(5);
		if (init?.method === "POST") {
			posts.push({ path, body: JSON.parse(String(init.body)) });
			spent = true;
			return Response.json({
				...request,
				status: "confirmed",
				version: 3,
				decidedAt: at,
			});
		}
		if (path === "tasks")
			return Response.json({
				tasks: [task],
				more: false,
				campaigns: true,
				todos: true,
				standing: true,
				rules: ["scribe", "proof", "guide"].map((name) => ({
					name,
					displayName: name,
				})),
			});
		if (path === "tasks/status") return Response.json({ cards: [] });
		if (path === "tasks/audit") return Response.json(task);
		if (path === list)
			return Response.json({ requests: spent ? [] : [request], more: false });
		if (path === exact) return Response.json(request);
		if (path === "tasks/audit/campaign-history")
			return Response.json({
				total: 0,
				matches: 0,
				campaigns: [],
				more: false,
			});
		return Response.json({ entries: [], more: false });
	}) as typeof fetch);
	restore = () => fetcher.mockRestore();
	await page.render(<Board />);
	await click(open);
	expect(field("document").value).toBe("Draft duties");
	expect(page.container.textContent).toContain("Tuesday at noon");
}

test("the owner's edits survive refresh and reopening; one decision sends the edited slot order and assignee", async () => {
	await boot(proposal);
	expect(field("assignee").value).toBe("proof");
	expect(field("kind").value).toBe("monthly-last-weekday");
	expect(field("weekday").value).toBe("fri");
	expect(field("time").value).toBe("16:00");
	expect(field("date").value).toBe(once.date);
	expect(field("date", 1).value).toBe(every.startDate);
	expect(field("interval").value).toBe("2");
	expect(
		page.container.querySelectorAll(".standing-days input:checked"),
	).toHaveLength(2);
	await fill("document", "Owner duties");
	await fill("assignee", "scribe");
	await fill("time", "17:30");
	await fill("date", "2099-06-02");
	await page.act(() => tapFrame({ type: "changed" }));
	await click("Standing request");
	await click(open);
	expect(field("document").value).toBe("Owner duties");
	expect(field("assignee").value).toBe("scribe");
	expect(field("time").value).toBe("17:30");
	expect(posts).toEqual([]);
	await page.act(() => {
		const b = button(confirm);
		b?.click();
		b?.click();
	});
	expect(posts).toEqual([
		{
			path: `${exact}/confirm`,
			body: {
				version: 2,
				taskVersion: 4,
				source: null,
				document: "Owner duties",
				assignee: "scribe",
				schedules: [
					{ ...monthly, time: "17:30" },
					{ kind: "once", time: once.time, date: "2099-06-02" },
					weekly,
					every,
				],
			},
		},
	]);
});

test("phone: a deleted suggestion never falls back to the current knight", async () => {
	await boot({ ...proposal, assignee: "gone" }, 390);
	expect(field("assignee").value).toBe("");
	expect(page.container.textContent).toContain(
		"That rule is no longer available",
	);
	expect(button(confirm)?.disabled).toBe(true);
	expect(posts).toEqual([]);
	await fill("assignee", "proof");
	await click(confirm);
	expect(posts).toHaveLength(1);
	expect(posts[0]?.body).toMatchObject(proposal);
});

test("legacy reviews keep manual timing, never parse the original free text", async () => {
	await boot({});
	expect(field("assignee").value).toBe("scribe");
	expect(field("kind").value).toBe("");
	expect(field("time").value).toBe("");
	expect(button(confirm)?.disabled).toBe(true);
	expect(posts).toEqual([]);
});
