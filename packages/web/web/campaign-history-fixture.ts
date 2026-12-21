import { afterAll, beforeAll } from "bun:test";
import { partial } from "pi-roundtable/testing";
import type { TaskDetailView } from "../src/api-types.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { loadKit } from "./lib/kit.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";

export let page: TestPage;
export const get = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
export const type = async (selector: string, value: string) => {
	const el = get(selector);
	if (!el) throw new Error(`Missing ${selector}`);
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set?.call(el, value);
		el.dispatchEvent(new Event("input", { bubbles: true }));
	});
};
const events = globalThis.EventSource;
beforeAll(async () => {
	page = await openPage();
	await Promise.all([
		loadKit(),
		import("./pages/task-board.tsx"),
		import("./pages/workspace.tsx"),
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
afterAll(async () => {
	setConnection(undefined);
	await page.unmount();
	await releaseDom();
	Reflect.set(globalThis, "EventSource", events);
});

export const standingPath = "api/tasks/entry/standing";
export const confirmed = (assignmentVersion: number) =>
	json({
		settings: {
			id: "approved",
			taskId: "entry",
			assignee: "scribe",
			assignmentVersion,
			document: "Private handoff",
			timeZone: "UTC",
			schedules: [],
		},
		schedules: [],
		nextRun: null,
	});

export const at = "2026-10-12T01:00:00Z";
export const session = (conversationId: string) => ({
	conversationId,
	taskId: "entry",
	agent: "scribe",
	assignmentVersion: 1,
	createdAt: at,
});
export const old = session("old");
export const latest = session("latest");
export const next = session("next");
export const base: TaskDetailView = {
	id: "entry",
	version: 4,
	assignee: "scribe",
	assignmentVersion: 1,
	createdAt: at,
	updatedAt: at,
	title: "Numbers",
	description: "Private handoff",
	progress: "",
	handoff: "",
	work: { initial: { ...old, version: 1, document: "Private handoff" } },
	status: "open",
	history: [],
	sessions: [session("unused"), old, latest],
};
export const root = "api/tasks/entry/campaign-history";
export const report = {
	...old,
	closedAt: at,
	result: "Seven checked",
	evidence: "Appendix 3",
	unfinished: ["English copy"],
};
export const row = (link: typeof old, number: number) => ({
	...link,
	number,
	startedAt: at,
	title: "Numbers",
	closed: link === old,
	preview: link === old ? report.result : "Fresh numbers",
});
export const first = {
	campaigns: [
		{
			...row(latest, 2),
			preview: "Incoming task Webhook.",
			webhookName: "Build\n\u202e<b>",
		},
	],
	total: 2,
	matches: 2,
	more: true,
	cursor: "next & page",
};
export const last = {
	campaigns: [row(old, 1)],
	total: 2,
	matches: 2,
	more: false,
};
export const closedLatest = {
	...row(latest, 2),
	total: 2,
	closed: true,
	closing: { ...report, ...latest },
};
export const closedHead = {
	session: latest,
	campaignClosed: true,
	next: "tail",
	messages: Array.from({ length: 25 }, (_, i) => ({
		id: `past${i}`,
		turnId: `t${i}`,
		role: "assistant",
		text: `Partial history ${i}`,
		at,
		files: [],
	})),
};
export const running = (requestId: string) => ({
	...old,
	status: "running",
	requestId,
	revision: 4,
	placement: 10,
	placedAt: at,
	updatedAt: at,
	title: "Numbers",
	readOnly: false,
});

export const json = (body: unknown, status = 200) =>
	Response.json(body, { status });

export function campaignRead(
	path: string,
	query: URLSearchParams,
	task: TaskDetailView,
	campaigns: boolean,
	standing = !!task.standing,
) {
	if (path === "api/tasks")
		return json({
			tasks: [task],
			rules: [{ name: "scribe", displayName: "Scribe" }],
			more: false,
			...(campaigns && { campaigns: true }),
			...(standing && { standing: true }),
		});
	if (path === "api/tasks/status") return json({ cards: [] });
	if (path === "api/tasks/entry") return json(task);
	if (path === standingPath)
		return standing ? confirmed(task.assignmentVersion) : json({}, 404);
	if (path === root) {
		if (query.has("query"))
			return json({
				...last,
				matches: query.has("includeClosings") ? 1 : 0,
				campaigns: query.has("includeClosings") ? last.campaigns : [],
			});
		return json(query.has("cursor") ? last : first);
	}
	for (const link of [old, latest, next]) {
		if (path === `${root}/${link.conversationId}`)
			return json({
				// The prepared but unused first link does not count as an outing.
				...row(link, task.sessions.indexOf(link)),
				total: task.sessions.length - 1,
				closing: link === old ? report : null,
			});
		if (path === `api/tasks/entry/sessions/${link.conversationId}/history`)
			return json({
				session: link,
				...(link === old && campaigns && { campaignClosed: true }),
				messages: [
					{
						id: "reply",
						turnId: "t",
						role: "assistant",
						text: `Thread ${link.conversationId}`,
						at,
						files: [],
					},
				],
			});
	}
	return json({ entries: [], more: false });
}

export function closingRefresh(tail: Promise<Response>) {
	return (path: string, query: URLSearchParams) => {
		if (path.endsWith("/latest/history"))
			return query.has("after") ? tail : json(closedHead);
		if (path === `${root}/latest`) return json(closedLatest);
	};
}

export const config = {
	title: "Work",
	timeZone: "UTC",
	mountPath: "/app",
	panes: ["rooms", "workspace"],
	tier: "owner",
	app: {
		protocol: "test",
		surface: "app",
		home: "chats",
		taskWorkspace: true,
		openCoordinator: true,
	},
};
export const rooms = {
	rooms: [
		{
			key: "app:agent.guide",
			name: "guide",
			kind: "agent",
			displayName: "Guide",
			home: true,
			coordinator: true,
			mode: { yolo: false, longRunning: false },
		},
	],
	hidden: [],
	pins: [],
	folders: [],
};
