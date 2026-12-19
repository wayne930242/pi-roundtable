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
import { GUIDE, message } from "./rooms-fixture.ts";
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
function listing(task: TaskDetailView, text = "Last reply", count = 7) {
	const preview = { text, count, at };
	return Response.json({
		tasks: [
			{
				...task,
				sessions: task.sessions.map((link) => ({ ...link, preview })),
			},
		],
		todos: task.standingPending,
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
async function boot(
	first = child(archive),
	read?: (
		path: string,
		query: URLSearchParams,
		method: string,
	) => Response | Promise<Response> | undefined,
) {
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
		const custom = read?.(path, url.searchParams, init?.method ?? "GET");
		if (custom) return custom;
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

const button = (label: string) =>
	[...page.container.querySelectorAll("button")].find(
		(el) => el.textContent.trim() === label,
	);
const documentField = () =>
	page.container.querySelector<HTMLTextAreaElement>(
		'.handoff-editor textarea[name="document"]',
	);
async function editDocument() {
	await page.click(button("Continue manually") ?? null);
	const field = documentField();
	if (!field) throw Error("Missing manual handoff");
	await page.act(() => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(field, "Unsaved local edits");
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	expect(documentField()?.value).toBe("Unsaved local edits");
}

for (const delayed of ["detail", "list"]) {
	test(`a delayed ${delayed} cannot erase edits made after source restoration`, async () => {
		await boot(child());
		await go("task:entry");
		const old = Promise.withResolvers<Response>();
		if (delayed === "detail") detail = () => old.promise;
		else list = () => old.promise;
		await refresh();
		list = () => listing(child(room));
		await search();
		expect(origin()).toBe(restored());
		await editDocument();
		await page.act(() =>
			old.resolve(
				delayed === "detail" ? Response.json(child()) : listing(child()),
			),
		);
		expect(origin()).toBe(restored());
		expect(documentField()?.value).toBe("Unsaved local edits");
	});
}

for (const winner of ["search", "list", "detail"]) {
	test(`a winning ${winner} redaction retires the sourced edit, not the child`, async () => {
		await boot(child(room));
		await go("task:entry");
		await editDocument();
		const old = Promise.withResolvers<Response>();
		list = () => listing(child());
		detail = () => (winner === "list" ? old.promise : Response.json(child()));
		if (winner === "search") await search();
		else await refresh();
		expect(origin()).toBeUndefined();
		expect(documentField()?.value).toBe("Independent brief");
		if (winner === "list")
			await page.act(() => old.resolve(Response.json(child(room))));
		list = () => listing(child(room));
		detail = () => Response.json(child(room));
		await refresh();
		expect(origin()).toBe(restored());
		expect(documentField()?.value).toBe("Independent brief");
	});
}

for (const update of ["search", "redirect", "preview", "assignment"]) {
	test(`a ${update} refresh: restart a slow campaign choice only for a changed session`, async () => {
		const earlier = { ...session, conversationId: "first" };
		const task: TaskDetailView = {
			...child(room, false),
			standingPending: true,
			sessions: [earlier, session],
		};
		const campaign = (link: typeof session, number: number) => ({
			...link,
			number,
			preview: "",
			startedAt: at,
			closed: true,
			title: task.title,
		});
		const pending = Promise.withResolvers<Response>();
		const retry = Promise.withResolvers<void>();
		const reassigned = { ...earlier, assignmentVersion: 1 };
		const tail = (link = earlier) =>
			Response.json({
				campaigns: [campaign(link, 1)],
				total: 2,
				matches: 2,
				more: false,
			});
		let tails = 0;
		await boot(task, (path, query) => {
			if (path === "tasks/entry/standing/requests")
				return Response.json({
					more: false,
					requests: [
						{
							id: "request",
							taskId: task.id,
							version: 2,
							status: "pending",
							createdAt: at,
							conversationId: null,
							agent: null,
							review: {
								agent: "guide",
								taskVersion: task.version,
								document: "Ongoing work",
								duplicateCheck: "Checked",
								schedules: [
									{ kind: "once", date: "2099-03-01", time: "11:00" },
								],
							},
						},
					],
				});
			if (path.endsWith("todos"))
				return Response.json({ todos: [], total: 0, more: false });
			if (path !== "tasks/entry/campaign-history") return;
			if (query.has("cursor"))
				return ++tails === 1
					? pending.promise
					: retry.promise.then(() =>
							tail(update === "assignment" ? reassigned : earlier),
						);
			return Response.json({
				campaigns: [campaign(session, 2)],
				matches: 2,
				total: 2,
				more: true,
				cursor: "older",
			});
		});
		await go("task:entry");
		if (update === "search" || update === "redirect") await search();
		await page.click(button("Review and confirm") ?? null);
		expect(tails).toBe(1);
		const confirm = () => button("Confirm standing task")?.disabled;
		expect(confirm()).toBeTrue();
		if (update === "redirect")
			list = () =>
				listing({ ...task, work: { ...task.work, source: archive } });
		for (const id of [1, 2]) {
			if (update === "assignment") {
				list = () => listing({ ...task, sessions: [reassigned, session] });
				await refresh();
				break;
			}
			if (update === "preview") {
				list = () => listing(task, `New preview ${id}`, 7 + id);
				await refresh();
			} else {
				await page.act(() =>
					tapFrame({
						type: "edited",
						room: GUIDE,
						message: message(id, GUIDE),
					}),
				);
			}
		}
		await page.act(() => pending.resolve(tail()));
		const enabledAfterFirst = confirm() === false;
		await page.act(() => retry.resolve());
		expect(confirm()).toBeFalse();
		expect({ tails, enabledAfterFirst }).toEqual({
			tails: update === "search" || update === "redirect" ? 1 : 2,
			enabledAfterFirst: update !== "assignment",
		});
	});
}

const next = { ...session, conversationId: "second" };
const started = (source?: TaskWorkSource): TaskDetailView => ({
	...child(source, false),
	standing: true,
});
const repeatPath = "tasks/entry/standing/start";
const stopped = () =>
	Response.json({ version: 5, status: "stopped", session: next });

for (const source of [undefined, room]) {
	test(`a stopped repeat keeps the search result's ${source ? "redirect" : "removal"} until the next task read`, async () => {
		const repeat = Promise.withResolvers<Response>();
		await boot(started(archive), (path) => {
			if (path === repeatPath) return repeat.promise;
		});
		await go("task:entry");
		expect(origin()).toBe(hrefFor("tasks", segmentKey(archive)));
		await page.click(button("Continue manually") ?? null);
		expect(reads).toContain(repeatPath);
		list = () => listing(started(source));
		await search();
		const expected = source ? restored() : undefined;
		expect(origin()).toBe(expected);

		// Hold the automatic refresh so only the receipt advances the board.
		const fresh = Promise.withResolvers<void>();
		const checked = {
			...started(source ? undefined : room),
			version: 5,
			sessions: [session, next],
		};
		list = () => fresh.promise.then(() => listing(checked));
		detail = () => fresh.promise.then(() => Response.json(checked));
		await page.act(() => repeat.resolve(stopped()));
		const afterStop = origin();
		expect(button("Conversation 2")).toBeDefined();
		expect(button("Continue manually")?.disabled).toBeFalse();
		expect(find(".standing-overview")?.textContent).toContain(
			"Scheduled brief",
		);
		expect(reads.filter((path) => path === repeatPath)).toHaveLength(1);
		await page.act(() => fresh.resolve());
		expect(origin()).toBe(source ? undefined : restored());
		expect(afterStop).toBe(expected);
	});
}

test("two receipts without a task read still honor a search issued during the first start", async () => {
	const first = Promise.withResolvers<Response>();
	const second = Promise.withResolvers<Response>();
	const searchResult = Promise.withResolvers<Response>();
	let starts = 0;
	await boot(started(room), (path, query) => {
		if (path === repeatPath)
			return ++starts === 1 ? first.promise : second.promise;
		if (path === "tasks" && query.has("query")) return searchResult.promise;
	});
	await go("task:entry");
	await page.click(button("Continue manually") ?? null);
	await search();
	const refreshDone = Promise.withResolvers<void>();
	const third = { ...session, conversationId: "third" };
	const updated = {
		...started(),
		version: 6,
		sessions: [session, next, third],
	};
	list = () => refreshDone.promise.then(() => listing(updated));
	detail = () => refreshDone.promise.then(() => Response.json(updated));
	await page.act(() => first.resolve(stopped()));
	await page.click(button("Continue manually") ?? null);
	expect(starts).toBe(2);
	await page.act(() => searchResult.resolve(listing(started())));
	await page.act(() =>
		second.resolve(
			Response.json({ version: 6, status: "stopped", session: third }),
		),
	);
	expect(button("Conversation 3")).toBeDefined();
	const afterBoth = origin();
	await page.act(() => refreshDone.resolve());
	expect(afterBoth).toBeUndefined();
});

test("a stopped repeat from a prior login cannot add a session or restore a link", async () => {
	const repeat = Promise.withResolvers<Response>();
	await boot(started(archive), (path) => {
		if (path === repeatPath) return repeat.promise;
	});
	await go("task:entry");
	await page.click(button("Continue manually") ?? null);
	expect(reads).toContain(repeatPath);
	list = () => listing(started());
	detail = () => Response.json(started());
	await page.act(() => {
		ready();
	});
	await page.act(() => repeat.resolve(stopped()));
	expect(button("Conversation 1")).toBeDefined();
	expect(button("Conversation 2")).toBeUndefined();
	expect(origin()).toBeUndefined();
});

test("a new conversation on a reassigned branch cannot bring back its removed source", async () => {
	const old = { ...session, conversationId: "original", assignmentVersion: 1 };
	const reassigned = (source?: TaskWorkSource) => ({
		...child(source, false),
		work: { source, initial: { ...old, version: 1, document: "First draft" } },
		sessions: [old, session],
	});
	const pending = Promise.withResolvers<Response>();
	await boot(reassigned(room), (path) => {
		if (path === "tasks/entry/sessions") return pending.promise;
		if (path === "tasks/entry/sessions/second/history")
			return Response.json({ session: next, messages: [] });
	});
	await go("outing");
	expect(origin()).toBe(restored());
	await page.click(button("New conversation") ?? null);
	expect(reads).toContain("tasks/entry/sessions");
	list = () => listing(reassigned());
	detail = () => Response.json(reassigned());
	await search();
	expect(origin()).toBeUndefined();
	await page.act(() =>
		pending.resolve(Response.json({ version: 5, session: next })),
	);
	expect(window.location.pathname).toBe("/app/tasks/second");
	expect(find(".task-content")?.textContent).toContain("Last reply");
	expect(origin()).toBeUndefined();
});

test("a stopped campaign retry keeps the draft and the redirected source", async () => {
	const pending = Promise.withResolvers<Response>();
	const path = "tasks/entry/campaign-history/outing";
	await boot(child(archive, false), (url) => {
		if (url === `${path}/again`) return pending.promise;
		if (url === "tasks/entry/sessions/outing/history")
			return Response.json({ session, campaignClosed: true, messages: [] });
		if (url === path)
			return Response.json({
				...session,
				number: 1,
				total: 1,
				closed: true,
				startedAt: at,
				preview: "Done",
				closing: {
					...session,
					closedAt: at,
					result: "Done",
					evidence: "Page 1",
					unfinished: [],
				},
			});
	});
	await go("outing");
	expect(origin()).toBe(hrefFor("tasks", segmentKey(archive)));
	await page.click(button("Do it again · New campaign") ?? null);
	const editor = () =>
		page.container.querySelector<HTMLTextAreaElement>(
			".campaign-footer textarea",
		);
	await page.act(() => {
		const field = editor();
		if (!field) throw Error("Missing campaign draft");
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(field, "Review new data");
		field.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await page.click(find('.campaign-footer button[type="submit"]'));
	expect(reads).toContain(`${path}/again`);
	list = () => listing(child(room, false));
	detail = () => Response.json(child(room, false));
	await search();
	expect(origin()).toBe(restored());
	await page.act(() => pending.resolve(stopped()));
	expect(editor()?.value).toBe("Review new data");
	expect(find(".task-content")?.textContent).toContain("Original handoff");
	expect(origin()).toBe(restored());
});

test("a full detail from completing the task outranks an older search", async () => {
	const task = child(undefined, false);
	await boot(task, (path, _, method) => {
		if (path === "tasks/entry" && method === "POST")
			return Response.json({
				...child(room, false),
				version: 5,
				status: "completed",
			});
	});
	await go("outing");
	await search();
	expect(origin()).toBeUndefined();
	await page.click(find(".task-menu"));
	await page.click(button("Complete") ?? null);
	expect(find(".task-heading")?.textContent).toContain("Completed");
	expect(origin()).toBe(restored());
});

test("an older task revision cannot override a newer listing's source", async () => {
	await boot({ ...child(room), version: 5 });
	detail = () => Response.json(child());
	await go("task:entry");
	expect(origin()).toBe(restored());
});
