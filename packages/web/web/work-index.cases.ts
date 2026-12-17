import { expect, test } from "bun:test";
import type { TaskDetailView } from "../src/api-types.ts";
import { navigate } from "./lib/router.ts";
import type { WorkFixture } from "./work-index.test.tsx";

export function workCases(fixture: () => WorkFixture) {
	test("the search shortcut on the coordinator focuses the same work search, not a roster", async () => {
		const { boot, page, shown, find } = fixture();
		await boot();
		await shown("[data-primary] .composer");
		await page.act(() => {
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "k",
					ctrlKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		const search = await shown(".work-index input");
		expect(document.activeElement === search).toBe(true);
		expect(!!find("dialog.palette[open]")).toBe(false);
	});
	test("a ledger branch below a room opens its own detail and links back to the exact source", async () => {
		const {
			boot,
			clickText,
			config,
			find,
			json,
			page,
			posts,
			reply,
			shown,
			source,
		} = fixture();
		const branch: TaskDetailView = {
			id: "task-2",
			status: "open",
			createdAt: reply.at,
			updatedAt: reply.at,
			assignmentVersion: 1,
			version: 1,
			title: "Check receipts",
			description: "Own draft",
			handoff: "",
			progress: "",
			assignee: null,
			work: {
				source: {
					room: source.room,
					generation: source.generation,
					segment: source.segment,
					kind: "room",
				},
			},
			history: [],
			sessions: [],
		};
		await boot("/app/tasks", config, 1440, (path, q) => {
			if (path === "api/tasks/task-2") return json(branch);
			if (path === "api/tasks")
				return q.has("cursor")
					? json({ tasks: [branch], rules: [], more: false })
					: json({ tasks: [], rules: [], more: true, cursor: "next" });
		});
		await clickText(".task-index", "Load more");
		expect(find(".task-index")?.textContent).not.toContain(branch.title);
		await clickText(".task-index", "1 branch");
		await clickText(".task-index", branch.title);
		expect((await shown(".task-heading")).textContent).toContain(branch.title);
		await page.click(await shown(".task-detail .work-origin"));
		expect((await shown(".work-message")).textContent).toContain(reply.text);
		expect(posts).toEqual([]);
	});
	test("a schedule report appears in the open current segment, not only on the next visit", async () => {
		const {
			base,
			boot,
			changed,
			config,
			find,
			json,
			openSource,
			posts,
			reply,
			source,
		} = fixture();
		let reported = false;
		await boot("/app/tasks", config, 390, (path, q) => {
			if (path !== base) return;
			const latest = reported && !q.has("message");
			return json({
				...source,
				schedules: [
					{ id: 1, title: "Daily", recurrence: {}, nextRun: reply.at },
				],
				messages: latest
					? [reply, { ...reply, id: 43, text: "Second scheduled report" }]
					: [reply],
				more: false,
				newer: reported && !latest,
			});
		});
		await openSource();
		reported = true;
		await changed();
		expect(find(".task-content")?.textContent).toContain(
			"Second scheduled report",
		);
		expect(posts).toEqual([]);
	});
	test("search depth survives live refresh and Files with fresh cursors, not saved results", async () => {
		const {
			boot,
			changed,
			clickText,
			config,
			find,
			json,
			page,
			shown,
			source,
			type,
		} = fixture();
		let version = 1;
		await boot("/app/tasks", config, 1440, (path, q) => {
			if (path !== "api/tasks/sources" || !q.has("query")) return;
			if (q.has("cursor"))
				return q.get("cursor") === `cursor-${version}`
					? json({
							entries: [{ ...source, displayName: `Page two ${version}` }],
							more: false,
						})
					: json({}, 404);
			return json({ entries: [], more: true, cursor: `cursor-${version}` });
		});
		await type(".task-index input", "Cobalt");
		await clickText(".task-index", "Load more");
		await clickText(".task-index", "Page two 1");
		await shown(".work-message");
		version++;
		await changed();
		expect(find(".task-index")?.textContent).toContain("Page two 2");
		await page.act(() => navigate("workspace"));
		await shown(".ws-page");
		version++;
		await page.click(await shown(".work-back"));
		expect((await shown(".task-index .task-row")).textContent).toContain(
			"Page two 3",
		);
	});
	test("a page refusal revokes both the preview and the exact detail, even on a wide screen", async () => {
		const { base, boot, changed, config, json, openSource, page, reply, type } =
			fixture();
		let refused = false;
		await boot("/app/tasks", config, 1440, (path) =>
			refused && path === base ? json({}, 404) : undefined,
		);
		await openSource();
		await type(".task-composer textarea", "Retained private draft");
		refused = true;
		await changed();
		expect(page.container.textContent).not.toContain(reply.text);
		expect(page.container.querySelectorAll("textarea").length).toBe(0);
	});
	test("a delayed message page cannot restore revoked content", async () => {
		const {
			base,
			boot,
			changed,
			clickText,
			config,
			json,
			openSource,
			page,
			reply,
			source,
		} = fixture();
		const late = Promise.withResolvers<Response>();
		let refused = false;
		await boot("/app/tasks", config, 390, (path, q) => {
			if (path !== base) return;
			if (q.has("before")) return late.promise;
			return refused
				? json({}, 404)
				: json({ ...source, messages: [reply], more: true, newer: false });
		});
		await openSource();
		await clickText(".task-content", "Load earlier messages");
		refused = true;
		await changed();
		await page.act(() =>
			late.resolve(
				json({
					...source,
					messages: [{ ...reply, id: 41, text: "Earlier private content" }],
					more: false,
					newer: true,
				}),
			),
		);
		expect(page.container.textContent).not.toContain("Earlier private content");
		expect(page.container.textContent).toContain("Task unavailable.");
	});
	test("one successful resume reads the stored message; another login cannot inherit a pending draft or acknowledgement", async () => {
		const {
			base,
			boot,
			config,
			json,
			openSource,
			page,
			posts,
			ready,
			reply,
			shown,
			source,
			type,
		} = fixture();
		const late = Promise.withResolvers<Response>();
		let posted = 0;
		await boot("/app/tasks", config, 390, (path, _, post) => {
			if (post)
				return ++posted === 1 ? json({ ...source, message: 43 }) : late.promise;
			if (path === base && posted)
				return json({
					...source,
					messages: [reply, { ...reply, id: 43, text: "Stored on server" }],
					more: false,
					newer: false,
				});
		});
		await openSource();
		await type("textarea", "First message");
		await page.click(await shown(".task-composer button"));
		expect((await shown('[data-mid="43"]')).textContent).toContain(
			"Stored on server",
		);
		expect(((await shown("textarea")) as HTMLTextAreaElement).value).toBe("");
		await type("textarea", "Pending message");
		await page.click(await shown(".task-composer button"));
		await ready("another");
		await page.act(() => late.resolve(json({ ...source, message: 44 })));
		expect(page.container.textContent).not.toContain("Stored on server");
		expect(page.container.querySelectorAll("textarea").length).toBe(0);
		expect(posts).toHaveLength(2);
	});
}
