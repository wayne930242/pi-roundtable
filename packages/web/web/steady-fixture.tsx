// A task-workspace host for the steady shell's tests: a coordinator, a second fixed entry, an
// ordinary knight, tasks and schedules, over a counted fetch and a recorded connection.
import { spyOn } from "bun:test";
import { partial } from "pi-roundtable/testing";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	type ClientFrame,
	type ConfigView,
	type RoomView,
	type TaskDetailView,
} from "../src/api-types.ts";
import { App } from "./app.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { clearDrafts } from "./lib/drafts.ts";
import { loadKit } from "./lib/kit.ts";
import { navigate } from "./lib/router.ts";
import { type AppConnection, setConnection } from "./lib/socket.ts";
import { viewport } from "./workspace-fixture.tsx";

const at = "2026-10-12T01:00:00Z";
const agent = (name: string, displayName: string): RoomView => ({
	key: `app:agent.${name}`,
	kind: "agent",
	name,
	displayName,
	home: false,
	readOnly: false,
	typing: false,
	stoppable: false,
	mode: { yolo: false, longRunning: false },
});
export const guide: RoomView = {
	...agent("guide", "The guide"),
	home: true,
	coordinator: true,
	fixedEntry: true,
};
export const desk: RoomView = { ...agent("desk", "Desk"), fixedEntry: true };
export const scribe = agent("scribe", "Blue pencil");

const session = {
	taskId: "copy",
	agent: "scribe",
	conversationId: "first",
	assignmentVersion: 1,
	createdAt: at,
};
export const task: TaskDetailView = {
	id: "copy",
	assignee: "scribe",
	title: "Copy for review",
	status: "open",
	description: "",
	handoff: "",
	progress: "",
	version: 1,
	assignmentVersion: 1,
	createdAt: at,
	updatedAt: at,
	sessions: [session],
	history: [],
};
export const config: ConfigView = {
	title: "Workspace",
	timeZone: "UTC",
	mountPath: "/app",
	panes: ["rooms", "schedules", "workspace"],
	tier: "owner",
	app: {
		surface: "app",
		protocol: APP_PROTOCOL,
		openCoordinator: true,
		taskWorkspace: true,
	},
};

type Answer = (
	path: string,
	query: URLSearchParams,
	init?: RequestInit,
) => unknown;

export interface SteadyFixture {
	page: TestPage;
	/** Every request in order, as `path?query`. */
	reads: string[];
	/** What the page sent over its socket, focus included. */
	sent: ClientFrame[];
	boot(options?: {
		path?: string;
		width?: number;
		rooms?: RoomView[];
		answer?: Answer;
		settings?: ConfigView;
	}): Promise<void>;
	find(selector: string): HTMLElement | null;
	/** The first element that is on screen, not in a kept page that is out of view. */
	shown(selector: string, text?: string): Promise<HTMLElement>;
	go(pane: string, key?: string): Promise<void>;
	ready(principal?: string): Promise<void>;
	resize(width: number): Promise<void>;
	type(selector: string, text: string): Promise<void>;
	reset(): Promise<void>;
	close(): Promise<void>;
}

/** Whether an element is part of what the person can reach now. */
export const reachable = (node: Element) => !node.closest("[inert]");

export async function steadyFixture(): Promise<SteadyFixture> {
	const page = await openPage();
	const account = document.createElement("link");
	account.id = "account-styles";
	document.head.append(account);
	await Promise.all([
		loadKit(),
		import("./pages/room.tsx"),
		import("./pages/task-board.tsx"),
		import("./pages/schedules.tsx"),
		import("./pages/settings.tsx"),
		import("./pages/workspace.tsx"),
		import("./components/host-ui.tsx"),
		import("./components/room-menu.tsx"),
	]);
	const events = globalThis.EventSource;
	Reflect.set(
		globalThis,
		"EventSource",
		class extends EventTarget {
			close() {}
		},
	);
	const sent: ClientFrame[] = [];
	const reads: string[] = [];
	setConnection(
		partial<AppConnection>({
			send: (frame: ClientFrame) => {
				sent.push(frame);
				return true;
			},
			focus: (room: string | undefined) => {
				sent.push({ type: "focus", ...(room ? { room } : {}) });
				store.dispatch({ type: "focused", room });
			},
		}),
	);
	let restore = () => {};
	const signIn = (principal: string) =>
		store.dispatch({
			type: "ready",
			protocol: APP_PROTOCOL_VERSION,
			principal,
			name: principal,
			uploads: { perMessage: 3, maxBytes: 1000 },
		});
	const find = (selector: string) =>
		page.container.querySelector<HTMLElement>(selector);
	const shown = async (selector: string, text = "") => {
		const until = Date.now() + 1500;
		do {
			const node = [
				...page.container.querySelectorAll<HTMLElement>(selector),
			].find((one) => reachable(one) && one.textContent.includes(text));
			if (node) return node;
			await page.act(() => Bun.sleep(10));
		} while (Date.now() < until);
		throw new Error(
			`Missing ${selector} ${text} at ${window.location.pathname}: ${page.container.textContent.slice(0, 300)}`,
		);
	};
	return {
		page,
		reads,
		sent,
		find,
		shown,
		go: (pane, key) => page.act(() => navigate(pane, key)),
		ready: (principal = "owner") => page.act(() => signIn(principal)),
		// Happy DOM starts a new media query at false; the first event sets it to what it matches.
		resize: (width) =>
			page.act(() => {
				window.dispatchEvent(new Event("resize"));
				viewport(width);
			}),
		type: async (selector, text) => {
			const field = await shown(selector);
			await page.act(() => {
				Object.getOwnPropertyDescriptor(
					Object.getPrototypeOf(field),
					"value",
				)?.set?.call(field, text);
				field.dispatchEvent(new Event("input", { bubbles: true }));
			});
		},
		boot: async ({
			path = "/app/",
			width = 1440,
			rooms = [guide, desk, scribe],
			answer,
			settings = config,
		} = {}) => {
			viewport(width);
			window.history.replaceState(null, "", path);
			signIn("owner");
			reads.length = 0;
			sent.length = 0;
			const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
				input,
				init,
			) => {
				const url = new URL(String(input), "http://localhost/");
				const at = url.pathname.slice(1);
				reads.push(at + url.search);
				const own = await answer?.(at, url.searchParams, init);
				if (own instanceof Response) return own;
				if (own !== undefined) return Response.json(own);
				if (at === "api/config") return Response.json(settings);
				if (at === "api/rooms")
					return Response.json({ rooms, hidden: [], folders: [], pins: [] });
				if (at === "api/schedules")
					return Response.json({
						schedules: [
							{
								id: 1,
								title: "Morning brief",
								prompt: "Say what is new.",
								recurrence: { kind: "every", everyDays: 1, time: "07:30" },
								nextRun: "2026-10-13T07:30:00Z",
								label: "The guide",
								room: guide.key,
								createdBy: "Owner",
							},
						],
					});
				if (at === "api/workspace") return Response.json({ roots: [] });
				for (const room of rooms) {
					const base = `api/rooms/${encodeURIComponent(room.key)}`;
					if (at === `${base}/commands`) return Response.json({ commands: [] });
					if (at === `${base}/messages`)
						return Response.json({
							messages: [
								{
									id: 81,
									room: room.key,
									kind: "agent",
									agent: room.name,
									author: room.displayName,
									// Another viewer's answer is another one, so what is left of the owner's shows.
									text:
										store.getState().principal?.id === "owner"
											? `Answer from ${room.name}`
											: "Answer for someone else",
									at: task.createdAt,
									files: [],
								},
							],
							more: false,
							cards: [],
						});
				}
				if (!/^api\/(tasks|archive)/.test(at))
					return Response.json({}, { status: 404 });
				if (new Headers(init?.headers).get("x-task-principal") !== "owner")
					return Response.json({}, { status: 403 });
				if (at === "api/tasks")
					return Response.json({ tasks: [task], rules: [scribe], more: false });
				if (at === "api/tasks/status") return Response.json({ cards: [] });
				if (at === "api/tasks/copy") return Response.json(task);
				if (at === "api/tasks/copy/sessions/first/history")
					return Response.json({
						session,
						messages: [
							{
								id: "1",
								turnId: "t",
								role: "assistant",
								text: "First page",
								at: task.createdAt,
								files: [],
							},
						],
					});
				return Response.json({ entries: [], more: false });
			}) as typeof fetch);
			restore = () => fetcher.mockRestore();
			await page.render(<App />);
		},
		reset: async () => {
			await page.render(null);
			restore();
			clearDrafts();
			store.dispatch({ type: "gate", steps: [] });
			store.dispatch({ type: "rooms_loaded", rooms: [] });
		},
		close: async () => {
			setConnection(undefined);
			Reflect.set(globalThis, "EventSource", events);
			await page.unmount();
			await releaseDom();
		},
	};
}
