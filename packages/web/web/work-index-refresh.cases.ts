import { expect, test } from "bun:test";
import type {
	ServerFrame,
	TaskStatusCardView,
	TasksView,
} from "../src/api-types.ts";
import { store } from "./lib/app-store.ts";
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
	statusOriginCases(fixture);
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

const draft: TaskStatusCardView = {
	taskId: "sourced-draft",
	conversationId: "private /?#",
	title: "Private notebook brief",
	agent: "editor",
	assignmentVersion: 1,
	status: "running",
	revision: 1,
	placement: 1,
	placedAt: "2026-10-12T01:00:00Z",
	updatedAt: "2026-10-12T01:00:00Z",
	readOnly: false,
};
const ordinary: TaskStatusCardView = {
	...draft,
	taskId: "independent",
	conversationId: "regular",
	title: "Independent work",
	placement: 2,
};
const regular = '[data-primary] [data-task-conversation="regular"]';
const privateLink = `a[href="/app/tasks/${encodeURIComponent(draft.conversationId)}"]`;
const statusPath = "api/tasks/status";

function statusOriginCases(fixture: () => WorkFixture) {
	for (const width of [390, 1440]) {
		for (const frame of [
			{ type: "changed" },
			{ type: "room_changed", room: "app:agent.scribe" },
			{ type: "list_changed", kind: "agent" },
		] as const) {
			test(`home status at ${width} drops only the inaccessible draft on ${frame.type} without a task event`, async () => {
				const { boot, config, find, json, page, posts, shown, taskReads } =
					fixture();
				let visible = true;
				await boot("/app/", config, width, (path) => {
					if (path === statusPath)
						return json({ cards: visible ? [draft, ordinary] : [ordinary] });
					if (!visible && path === "api/tasks/sources")
						return json({ entries: [], more: false });
				});
				expect(
					(await shown(`[data-primary] ${privateLink}`)).textContent,
				).toContain(draft.title);
				const sibling = await shown(regular);
				expect(!!find(".split-list")).toBe(width === 1440);
				visible = false;
				await page.act(() => {
					store.dispatch(frame);
					tapFrame(frame);
				});
				expect(page.container.textContent).not.toContain(draft.title);
				expect(!!find(privateLink)).toBe(false);
				expect(find(regular) === sibling).toBe(true);
				expect(sibling.textContent).toContain(ordinary.title);
				expect(taskReads.filter((path) => path === statusPath)).toHaveLength(2);
				expect(
					taskReads.filter((path) => path.startsWith("api/tasks?")),
				).toHaveLength(width === 1440 ? 2 : 0);
				expect(posts).toEqual([]);
			});
		}
	}

	test("home status accepts progress during source churn, never an older grant or a late removed title", async () => {
		const {
			boot,
			config,
			find,
			json,
			page,
			posts,
			ready,
			shown,
			source,
			taskReads,
		} = fixture();
		let next: Response | Promise<Response> = json({ cards: [draft, ordinary] });
		const signals: (AbortSignal | null | undefined)[] = [];
		await boot("/app/", config, 390, (path, _, __, signal) => {
			if (path !== statusPath) return;
			signals.push(signal);
			return next;
		});
		await shown(regular);
		const pending = async (frame: ServerFrame) => {
			const reply = Promise.withResolvers<Response>();
			next = reply.promise;
			await page.act(() => tapFrame(frame));
			return (cards: TaskStatusCardView[]) =>
				page.act(() => reply.resolve(json({ cards })));
		};
		const late = await pending({ type: "changed" });
		const removal = await pending({ type: "room_changed", room: source.room });
		const progress = await pending({ type: "list_changed", kind: source.kind });
		await removal([{ ...ordinary, revision: 2, status: "writing" }]);
		expect(!!find(privateLink)).toBe(false);
		expect(find(regular)?.dataset.status).toBe("writing");
		await late([draft, ordinary]);
		expect(page.container.textContent).not.toContain(draft.title);
		expect(find(regular)?.dataset.status).toBe("writing");
		await progress([{ ...ordinary, revision: 3, status: "done" }]);
		expect(find(regular)?.dataset.status).toBe("done");

		const disconnected = await pending({ type: "changed" });
		await page.act(() =>
			store.dispatch({ type: "connection", status: "reconnecting" }),
		);
		expect(!!find(regular)).toBe(false);
		expect(signals.at(-1)?.aborted).toBe(true);
		await page.act(() => tapFrame({ type: "changed" }));
		expect(signals).toHaveLength(5);
		next = json({ cards: [ordinary] });
		await ready("owner");
		await disconnected([draft]);
		expect(!!find(privateLink)).toBe(false);
		expect(find(regular)?.dataset.status).toBe("running");
		const previousOwner = await pending({ type: "changed" });
		await ready("next-owner");
		expect(signals.at(-1)?.aborted).toBe(true);
		await previousOwner([draft]);
		expect(!!find("[data-task-conversation]")).toBe(false);
		expect(taskReads.filter((path) => path === statusPath)).toHaveLength(8);
		expect(posts).toEqual([]);
	});

	for (const route of ["/app/", "/app/tasks"]) {
		test(`one source invalidation refreshes status and each loaded ledger page once at ${route}`, async () => {
			const {
				boot,
				changed,
				clickText,
				config,
				json,
				posts,
				shown,
				taskReads,
			} = fixture();
			let cursor = "old";
			await boot(route, config, 1440, (path, query) => {
				if (path !== "api/tasks") return;
				const after = query.get("cursor");
				return json(
					after ? ledgerPage(`Tail ${after}`) : ledgerPage("Head", cursor),
				);
			});
			await clickText(".task-index", "Load more");
			const index = await shown(".task-index");
			expect(index.textContent).toContain("Tail old");
			taskReads.length = 0;
			cursor = "new";
			await changed();
			expect(index.textContent).toContain("Tail new");
			expect(index.textContent).not.toContain("Tail old");
			expect(taskReads.filter((path) => path.startsWith("api/tasks?"))).toEqual(
				[
					"api/tasks?previews=1&limit=25",
					"api/tasks?previews=1&limit=25&cursor=new",
				],
			);
			expect(taskReads.filter((path) => path === statusPath)).toHaveLength(1);
			expect(posts).toEqual([]);
		});
	}
}
