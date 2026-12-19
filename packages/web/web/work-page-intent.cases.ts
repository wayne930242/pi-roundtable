import { describe, expect, test } from "bun:test";
import type { TaskDetailView, TasksView } from "../src/api-types.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { navigate } from "./lib/router.ts";
import type { WorkFixture } from "./work-index.test.tsx";

const at = "2026-10-12T01:00:00Z";
const session = {
	taskId: "brief",
	conversationId: "old /?#",
	agent: "scribe",
	assignmentVersion: 1,
	createdAt: at,
};
const route = `/app/tasks/${encodeURIComponent(session.conversationId)}`;
const exact = `api/tasks/brief/sessions/${encodeURIComponent(session.conversationId)}/history`;
const target: TaskDetailView = {
	id: session.taskId,
	title: "Off-page brief",
	version: 3,
	status: "open",
	assignee: session.agent,
	assignmentVersion: 1,
	createdAt: at,
	updatedAt: at,
	description: "",
	progress: "",
	handoff: "",
	history: [],
	sessions: [session, { ...session, conversationId: "newer" }],
};
const rules = [{ name: session.agent, displayName: "Writer" }];
const head = (cursor: string): TasksView => ({
	rules,
	tasks: Array.from({ length: 25 }, (_, i) => ({
		...target,
		id: `task-${i}`,
		title: `Head ${cursor} ${i}`,
		sessions: [],
	})),
	more: true,
	cursor,
});
const tail = (title = target.title): TasksView => ({
	rules,
	tasks: [{ ...target, title }],
	more: false,
});
const status = ({ page }: WorkFixture) =>
	page.act(() => tapFrame({ type: "task_status_changed" }));
function detail(path: string) {
	if (path === "api/tasks/brief") return Response.json(target);
	if (path === exact)
		return Response.json({
			session,
			messages: [
				{
					id: "1",
					turnId: "1",
					role: "assistant",
					text: "Exact reply",
					at,
					files: [],
				},
			],
		});
}

export function pageIntentCases(fixture: () => WorkFixture) {
	describe("page intent", () => {
		test("a cold conversation bookmark reaches its exact reply while status updates keep changing the first cursor", async () => {
			const f = fixture();
			const { boot, config, page, json, find, posts, taskReads } = f;
			const pending = Promise.withResolvers<void>();
			const later = Promise.withResolvers<void>();
			const cursors: string[] = [];
			let generation = 0;
			await boot(route, config, 1440, (path, q) => {
				if (path !== "api/tasks") return detail(path);
				const cursor = q.get("cursor");
				if (!cursor) return json(head(`cursor-${generation}`));
				cursors.push(cursor);
				if (cursor === "after /&") return json(tail());
				return (cursor === "cursor-0" ? pending : later).promise.then(() =>
					json({ ...head("after /&"), tasks: [] }),
				);
			});
			expect(cursors).toContain("cursor-0");
			for (generation of [1, 2, 3]) {
				await status(f);
				expect(find(".task-index")?.textContent).toContain(
					`Head cursor-${generation} 0`,
				);
			}
			await page.act(() => pending.resolve());
			const during = find(".task-history")?.textContent ?? "";
			await status(f);
			await page.act(() => later.resolve());
			expect(during).toContain("Exact reply");
			expect(find(".task-history")?.textContent).toContain("Exact reply");
			expect(find(".task-index")?.textContent).not.toContain(target.title);
			expect(cursors).toEqual(["cursor-0", "after /&"]);
			expect(taskReads.some((url) => url.includes("/newer/"))).toBe(false);
			expect(window.location.pathname).toBe(route);
			expect(posts).toEqual([]);
		});

		for (const reason of ["miss", "error"]) {
			test(`a bookmark ${reason} catches up once from the latest head`, async () => {
				const f = fixture();
				const { boot, config, page, json, find, posts } = f;
				const pending = Promise.withResolvers<void>();
				const cursors: string[] = [];
				let generation = 0;
				await boot(route, config, 1440, (path, q) => {
					if (path !== "api/tasks") return detail(path);
					const cursor = q.get("cursor");
					if (!cursor) return json(head(`page-${generation}`));
					cursors.push(cursor);
					if (cursor === "page-2") return json(tail());
					return pending.promise.then(() =>
						reason === "miss"
							? json({ rules, tasks: [], more: false })
							: json({}, 500),
					);
				});
				for (generation of [1, 2]) await status(f);
				await page.act(() => pending.resolve());
				expect(find(".task-history")?.textContent).toContain("Exact reply");
				expect(find(".task-warning")).toBeNull();
				expect(cursors).toEqual(["page-0", "page-2"]);
				expect(posts).toEqual([]);
			});
		}

		for (const change of [
			"route",
			"ready",
			"owner",
			"unmount",
			"logout",
			"denial",
		]) {
			test(`a pending bookmark cannot outlive the ${change} boundary`, async () => {
				const f = fixture();
				const { boot, config, page, json, ready, taskReads, posts } = f;
				const pending = Promise.withResolvers<void>();
				let last: AbortSignal | undefined;
				let changed = false;
				await boot(route, config, 1440, (path, q, _, signal) => {
					if (path !== "api/tasks") return detail(path);
					if (changed) {
						if (change === "denial") return json({}, 403);
						if (change === "logout") return json({}, 401);
						return json({ rules, tasks: [], more: false });
					}
					if (!q.has("cursor")) return json(head("pending"));
					last = signal ?? undefined;
					return pending.promise.then(() => json(tail()));
				});
				expect(last?.aborted).toBe(false);
				changed = true;
				if (change === "route") await page.act(() => navigate("tasks"));
				else if (change === "denial" || change === "logout") await status(f);
				else if (change === "unmount") await page.render(null);
				else await ready(change === "owner" ? "someone-else" : "owner");
				await page.act(() => pending.resolve());
				expect(page.container.textContent).not.toContain("Exact reply");
				expect(taskReads).not.toContain("api/tasks/brief");
				expect(last?.aborted).toBe(true);
				expect(posts).toEqual([]);
			});
		}

		test("a transferred click finishes one full window under continuing status traffic, then catches up", async () => {
			const f = fixture();
			const { boot, config, page, json, clickText, shown, posts } = f;
			const pending = Promise.withResolvers<Response>();
			const replacement = Promise.withResolvers<Response>();
			const latest = Promise.withResolvers<void>();
			const calls: string[] = [];
			let generation = 0;
			await boot("/app/tasks", config, 1440, (path, q) => {
				if (path !== "api/tasks") return;
				const cursor = q.get("cursor");
				if (!cursor) return json(head(`page-${generation}`));
				calls.push(cursor);
				if (cursor === "page-0") return pending.promise;
				if (cursor === "page-1") return replacement.promise;
				return latest.promise.then(() => json(tail(`Tail ${cursor}`)));
			});
			const index = await shown(".task-index");
			await clickText(".task-index", "Load more");
			for (generation of [1, 2, 3]) await status(f);
			await page.act(() => pending.resolve(json(tail("Late reply"))));
			expect(index.textContent).not.toContain("Late reply");
			await page.act(() => replacement.resolve(json(tail("Tail page-1"))));
			const during = index.textContent;
			await page.act(() => latest.resolve());
			expect(during).toContain("Head page-1 0");
			expect(during).toContain("Tail page-1");
			expect(index.textContent).toContain("Head page-3 0");
			expect(index.textContent).toContain("Tail page-3");
			expect(index.textContent).not.toContain("Tail page-1");
			expect(calls).toEqual(["page-0", "page-1", "page-3"]);
			expect(posts).toEqual([]);
		});

		test("a terminal first page retires a pending rebuild before its stale tail can return", async () => {
			const f = fixture();
			const { boot, config, page, json, clickText, shown, posts } = f;
			const late = Promise.withResolvers<Response>();
			let pending: AbortSignal | undefined;
			let generation = 0;
			await boot("/app/tasks", config, 1440, (path, q, _, signal) => {
				if (path !== "api/tasks") return;
				if (generation === 2) return json(tail("Only remaining task"));
				if (!q.has("cursor")) return json(head(`cursor-${generation}`));
				if (generation === 0) return json(tail("Previous result"));
				pending = signal ?? undefined;
				return late.promise;
			});
			const index = await shown(".task-index");
			await clickText(".task-index", "Load more");
			expect(index.textContent).toContain("Previous result");
			generation++;
			await status(f);
			expect(pending?.aborted).toBe(false);
			generation++;
			await status(f);
			const before = index.textContent;
			await page.act(() => late.resolve(json(tail("Late result"))));
			expect(before).toContain("Only remaining task");
			expect(before).not.toContain("Previous result");
			expect(index.textContent).not.toContain("Late result");
			expect(pending?.aborted).toBe(true);
			expect(posts).toEqual([]);
		});

		test("a transferred click rejects a looping continuation just like a direct click", async () => {
			const f = fixture();
			const { boot, config, page, json, clickText, find, posts } = f;
			const old = Promise.withResolvers<Response>();
			let cursor = "original";
			await boot("/app/tasks", config, 1440, (path, q) => {
				if (path !== "api/tasks") return;
				if (!q.has("cursor")) return json(head(cursor));
				if (cursor === "original") return old.promise;
				if (cursor === "loop")
					return json({ ...tail("Invalid page"), more: true, cursor });
				return json(tail("Recovered"));
			});
			await clickText(".task-index", "Load more");
			cursor = "loop";
			await status(f);
			await page.act(() => old.resolve(json(tail("Late reply"))));
			expect(find(".task-index")?.textContent).not.toContain("Invalid page");
			expect(find(".task-index [role=alert]")?.textContent).toContain(
				"Could not load tasks.",
			);
			cursor = "valid";
			await clickText(".task-index", "Refresh tasks");
			expect(find(".task-index")?.textContent).toContain("Recovered");
			expect(posts).toEqual([]);
		});

		test("a click during a search refresh joins the new window without reading the old cursor", async () => {
			const f = fixture();
			const { boot, config, page, json, type, clickText, find, posts } = f;
			const fresh = Promise.withResolvers<Response>();
			const cursors: string[] = [];
			let refresh = false;
			await boot("/app/tasks", config, 1440, (path, q) => {
				if (path !== "api/tasks" || q.get("query") !== "head") return;
				const cursor = q.get("cursor");
				if (!cursor) return refresh ? fresh.promise : json(head("old"));
				cursors.push(cursor);
				return json(tail(`Result ${cursor}`));
			});
			await type(".task-index input", "head");
			refresh = true;
			await status(f);
			await clickText(".task-index", "Load more");
			await page.act(() => fresh.resolve(json(head("fresh"))));
			expect(find(".task-index")?.textContent).toContain("Result fresh");
			expect(cursors).toEqual(["fresh"]);
			expect(posts).toEqual([]);
		});

		test("retry after a failed continuation uses the fresh cursor to fulfill the original click", async () => {
			const { boot, config, json, shown, clickText, find, posts } = fixture();
			const calls: string[] = [];
			let retry = false;
			await boot("/app/tasks", config, 1440, (path, q) => {
				if (path !== "api/tasks") return;
				const cursor = q.get("cursor");
				if (!cursor) return json(head(retry ? "new" : "old"));
				calls.push(cursor);
				return cursor === "new" ? json(tail()) : json({}, 500);
			});
			const index = await shown(".task-index");
			await clickText(".task-index", "Load more");
			expect(find(".task-index [role=alert]")?.textContent).toContain(
				"Could not load tasks.",
			);
			retry = true;
			await clickText(".task-index", "Refresh tasks");
			expect(index.textContent).toContain(target.title);
			expect(find(".task-index [role=alert]")).toBeNull();
			expect(calls).toEqual(["old", "new"]);
			expect(posts).toEqual([]);
		});

		for (const change of ["search", "inclusion", "ready", "owner", "denial"]) {
			test(`the ${change} boundary drops an unfinished click, its depth and late rows`, async () => {
				const f = fixture();
				const { boot, config, json, page, type, clickText, ready, posts } = f;
				const pending = Promise.withResolvers<void>();
				const calls: string[] = [];
				let last: AbortSignal | undefined;
				let changed = false;
				await boot("/app/tasks", config, 1440, (path, q, _, signal) => {
					if (path !== "api/tasks") return;
					if (changed && change === "denial") return json({}, 403);
					const cursor = q.get("cursor");
					if (!cursor) return json(head(changed ? "new" : "old"));
					calls.push(cursor);
					last = signal ?? undefined;
					return pending.promise.then(() => json(tail()));
				});
				await clickText(".task-index", "Load more");
				expect(last?.aborted).toBe(false);
				changed = true;
				if (change === "search") await type(".task-index input", "new");
				else if (change === "inclusion")
					await clickText(".task-index", "Past and archived");
				else if (change === "denial") await status(f);
				else await ready(change === "owner" ? "other" : "owner");
				await page.act(() => pending.resolve());
				expect(last?.aborted).toBe(true);
				expect(calls).toEqual(["old"]);
				expect(page.container.textContent).not.toContain(target.title);
				expect(posts).toEqual([]);
			});
		}

		test("an archive 404 is optional only on the first page, not on a transferred click", async () => {
			const f = fixture();
			const { boot, config, page, json, source, type, clickText, shown } = f;
			const old = Promise.withResolvers<Response>();
			const calls: (string | null)[] = [];
			let phase = "absent";
			const result = (displayName: string, cursor?: string) =>
				json({
					entries: [
						{ ...source, displayName, segment: cursor ? 2 : 1, readOnly: true },
					],
					more: !!cursor,
					cursor,
				});
			await boot("/app/tasks", config, 1440, (path, q) => {
				if (path !== "api/archive/history" || q.get("query") !== "ink") return;
				const cursor = q.get("cursor");
				calls.push(cursor);
				if (phase === "absent") return json({}, 404);
				if (!cursor) return result(`First ${phase}`, phase);
				if (cursor === "old") return old.promise;
				if (cursor === "fresh") return result("Second fresh");
				return json({}, 404);
			});
			await type(".task-index input", "ink");
			await clickText(".task-index", "Include completed and archived");
			const index = await shown(".task-index");
			expect(calls).toEqual([null]);
			expect(index.querySelector("[role=alert]")).toBeNull();
			phase = "old";
			await status(f);
			await clickText(".task-index", "Load more");
			phase = "expired";
			await status(f);
			await page.act(() => old.resolve(result("Late reply")));
			expect(calls).toEqual([null, null, "old", null, "expired"]);
			expect(index.textContent).not.toContain("First expired");
			expect(index.textContent).not.toContain("First old");
			expect(index.textContent).not.toContain("Late reply");
			expect(index.textContent).toContain("Could not load tasks.");
			phase = "fresh";
			await clickText(".task-index", "Refresh tasks");
			expect(calls).toEqual([
				null,
				null,
				"old",
				null,
				"expired",
				null,
				"fresh",
			]);
			expect(index.textContent).toContain("First fresh");
			expect(index.textContent).toContain("Second fresh");
			expect(index.querySelector("[role=alert]")).toBeNull();
			expect(f.posts).toEqual([]);
		});

		for (const stream of [
			"home",
			"board",
			"search",
			"archive",
			"earlier",
			"receivers",
		]) {
			test(`one status update keeps an in-flight Load more for ${stream}`, async () => {
				const f = fixture();
				const {
					boot,
					config,
					json,
					page,
					clickText,
					type,
					shown,
					source,
					find,
					posts,
				} = f;
				const pending = Promise.withResolvers<void>();
				const path =
					stream === "archive"
						? "api/archive/history"
						: stream === "earlier"
							? "api/tasks/sources"
							: stream === "receivers"
								? "api/tasks/receivers"
								: "api/tasks";
				const search = stream === "search" || stream === "archive";
				const calls: string[] = [];
				let refreshing = false;
				const result = (title: string, cursor?: string) =>
					json({
						...(path === "api/tasks"
							? tail(title)
							: {
									entries: [
										{
											...source,
											room: `app:agent.${title}`,
											displayName: title,
											readOnly: true,
											current: false,
											schedules: [
												{ id: 1, title: "Daily", recurrence: {}, nextRun: at },
											],
										},
									],
								}),
						more: !!cursor,
						cursor,
					});
				await boot(
					stream === "home" ? "/app/" : "/app/tasks",
					config,
					1440,
					(url, q) => {
						if (url !== path || q.get("query") !== (search ? "match" : null))
							return;
						const cursor = q.get("cursor");
						if (!cursor)
							return path === "api/tasks"
								? json(head(refreshing ? "fresh" : "old"))
								: result("First", refreshing ? "fresh" : "old");
						calls.push(cursor);
						if (cursor === "old")
							return pending.promise.then(() => result("Late match"));
						if (cursor === "fresh") return result("Second match");
						return json({}, 410);
					},
				);
				if (search) await type(".task-index input", "match");
				if (stream === "archive")
					await clickText(".task-index", "Include completed and archived");
				if (stream === "earlier")
					await clickText(".task-index", "Past and archived");
				const index = await shown(".task-index");
				await clickText(".task-index", "Load more");
				expect(calls).toEqual(["old"]);
				refreshing = true;
				await status(f);
				await page.act(() => pending.resolve());
				expect(index.textContent).toContain("Second match");
				expect(index.textContent).not.toContain("Late match");
				expect(calls).toEqual(["old", "fresh"]);
				expect(find(".task-index [role=alert]")).toBeNull();
				expect(posts).toEqual([]);
			});
		}
	});
}
