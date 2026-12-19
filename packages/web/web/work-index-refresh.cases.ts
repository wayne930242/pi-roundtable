import { expect, test } from "bun:test";
import type { TasksView } from "../src/api-types.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import type { WorkFixture } from "./work-index.test.tsx";
import { pageIntentCases } from "./work-page-intent.cases.ts";

function ledgerPage(title: string, cursor?: string): TasksView {
	const at = "2026-10-12T01:00:00Z";
	return {
		tasks: [
			{
				id: title,
				title,
				status: "open",
				assignmentVersion: 1,
				version: 1,
				createdAt: at,
				updatedAt: at,
				assignee: null,
				description: "",
				progress: "",
				handoff: "",
				sessions: [],
			},
		],
		rules: [],
		more: !!cursor,
		...(cursor && { cursor }),
	};
}

export function workIndexRefreshCases(fixture: () => WorkFixture) {
	pageIntentCases(fixture);
	for (const denied of [false, true]) {
		test(`desktop home return keeps one history entry and focuses the draft (denied: ${denied})`, async () => {
			const { boot, config, find, json, page, shown, type } = fixture();
			window.history.replaceState(null, "", "/app/rooms");
			window.history.pushState(null, "", "/app/");
			await boot("/app/", config, 1024, (path) =>
				denied && path === "api/tasks" ? json({}, 403) : undefined,
			);
			const composer = await shown("[data-primary] .composer textarea");
			await type(".composer textarea", "Keep editing");
			const home = await shown(
				denied
					? ".split-list [role=alert] + button"
					: ".split-list .task-return",
			);
			const before = window.history.length;
			home.focus();
			await page.click(home);
			expect(window.history.length).toBe(before);
			expect(document.activeElement === composer).toBe(true);
			expect(find("[data-primary] .composer textarea") === composer).toBe(true);
			expect((composer as HTMLTextAreaElement).value).toBe("Keep editing");
			await page.act(() => window.history.back());
			await shown(".chat-list");
			expect(window.location.pathname).toBe("/app/rooms");
		});
	}
	test("the coordinator's direct room link still returns to home and Back restores the room", async () => {
		const { boot, config, page, shown } = fixture();
		const room = "/app/room/app%3Aagent.guide";
		await boot(room, config, 1440);
		await page.click(await shown(".split-list .task-return"));
		await shown("[data-primary] .composer");
		expect(window.location.pathname).toBe("/app/");
		await page.act(() => window.history.back());
		await shown(".room-back");
		expect(window.location.pathname).toBe(room);
	});
	test("home return in the phone drawer consumes only the drawer step", async () => {
		const { boot, page, shown, type } = fixture();
		await boot("/app/tasks");
		await page.click(await shown(".task-index .task-return"));
		const picture = await shown("[data-primary] .room-picture");
		await type(".composer textarea", "Mobile draft");
		picture.focus();
		await page.click(picture);
		await page.click(await shown(".switcher-panel .task-return"));
		await shown('.switcher[data-state="closed"]');
		expect(document.activeElement === picture).toBe(true);
		expect(
			((await shown(".composer textarea")) as HTMLTextAreaElement).value,
		).toBe("Mobile draft");
		await page.act(() => window.history.back());
		await shown(".task-index");
		expect(window.location.pathname).toBe("/app/tasks");
	});
	for (const route of ["/app/", "/app/tasks"]) {
		test(`a status frame rebuilds the ledger only from the fresh head at ${route}`, async () => {
			const {
				boot,
				clickText,
				config,
				find,
				json,
				page,
				posts,
				shown,
				source,
			} = fixture();
			const head = Promise.withResolvers<Response>();
			const calls: (string | null)[] = [];
			let updating = false;
			await boot(route, config, 1440, (path, q) => {
				if (updating && path === "api/tasks/sources")
					return json({
						entries: [{ ...source, displayName: "Fresh source" }],
						more: false,
					});
				if (path !== "api/tasks") return;
				const cursor = q.get("cursor");
				if (!updating)
					return json(
						cursor ? ledgerPage("Old second") : ledgerPage("Old first", "old"),
					);
				calls.push(cursor);
				if (!cursor) return head.promise;
				if (cursor === "new") return json(ledgerPage("New second", "last"));
				if (cursor === "last") return json(ledgerPage("New third"));
				return json({}, 410);
			});
			const index = await shown(".task-index");
			await clickText(".task-index", "Load more");
			expect(index.textContent).toContain("Old second");
			updating = true;
			await page.act(() => tapFrame({ type: "task_status_changed" }));
			const pending = index.textContent;
			await page.act(() => head.resolve(json(ledgerPage("New first", "new"))));
			expect(calls).toEqual([null, "new"]);
			expect(pending).toContain("Old second");
			expect(pending).toContain("Fresh source");
			expect(index.textContent).toContain("New second");
			expect(index.textContent).not.toContain("Old second");
			expect(find(".task-index [role=alert]")).toBeNull();
			await clickText(".task-index", "Load more");
			expect(index.textContent).toContain("New third");
			expect(calls).toEqual([null, "new", "last"]);
			expect(posts).toEqual([]);
		});
	}
	test("a paged ledger search refreshes before the unfiltered head arrives", async () => {
		const { boot, clickText, config, json, page, shown, type } = fixture();
		const head = Promise.withResolvers<Response>();
		let version = 1;
		const calls: (string | null)[] = [];
		await boot("/app/", config, 1440, (path, q) => {
			if (path !== "api/tasks") return;
			if (!q.has("query")) return version === 2 ? head.promise : undefined;
			if (q.get("query") !== "invoice") return json({}, 400);
			const cursor = q.get("cursor");
			calls.push(cursor);
			return json(
				cursor
					? ledgerPage(`invoice ${cursor}`)
					: ledgerPage("invoice", `page-${version}`),
			);
		});
		await type(".task-index input", "invoice");
		await clickText(".task-index", "Load more");
		version++;
		await page.act(() => tapFrame({ type: "task_status_changed" }));
		const index = await shown(".task-index");
		const pending = index.textContent;
		await page.act(() => head.resolve(json(ledgerPage("Unfiltered"))));
		expect(pending).toContain("invoice page-2");
		expect(index.textContent).not.toContain("Unfiltered");
		expect(calls).toEqual([null, "page-1", null, "page-2"]);
	});
	test("returning to a failed ledger retries from a new head and keeps its depth", async () => {
		const { boot, changed, clickText, config, json, openSource, page, shown } =
			fixture();
		let version = 1;
		const calls: (string | null)[] = [];
		await boot("/app/tasks", config, 390, (path, q) => {
			if (path !== "api/tasks") return;
			const cursor = q.get("cursor");
			calls.push(cursor);
			if (!cursor) return json(ledgerPage("First", `cursor-${version}`));
			if (version === 2) return json({}, 500);
			return json(ledgerPage(`Second ${cursor}`));
		});
		await clickText(".task-index", "Load more");
		await openSource();
		version++;
		await changed();
		expect(calls).toContain("cursor-2");
		calls.length = 0;
		version++;
		await page.act(() => window.history.back());
		const index = await shown(".task-index");
		expect(calls).toEqual([null, "cursor-3"]);
		expect(index.textContent).toContain("Second cursor-3");
	});
}
