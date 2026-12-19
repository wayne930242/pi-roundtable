import { expect, test } from "bun:test";
import type { TaskDetailView } from "../src/api-types.ts";
import { tapFrame } from "./lib/frame-taps.ts";
import { navigate } from "./lib/router.ts";
import type { WorkFixture } from "./work-index.test.tsx";
import { viewport } from "./workspace-fixture.tsx";

export function workCases(fixture: () => WorkFixture) {
	test("fresh listings can restore a missing Files destination but not its draft", async () => {
		const {
			boot,
			config,
			base,
			json,
			source,
			openSource,
			type,
			shown,
			page,
			changed,
			find,
		} = fixture();
		let denied = false;
		let hits = 0;
		await boot("/app/tasks", config, 390, (path, q) => {
			if (path === base && denied) return json({}, 404);
			if (path === "api/tasks/sources") {
				if (!denied && q.get("query") === "Cobalt") hits++;
				return json({ entries: denied ? [] : [source], more: false });
			}
		});
		await openSource();
		await type("textarea", "Private, do not restore");
		denied = true;
		await page.act(() => navigate("workspace"));
		await shown(".ws-page");
		const home = await shown(".work-back");
		expect(home.getAttribute("href")).toBe("/app/");
		await page.click(home);
		await shown("[data-primary] .room-head h1");
		denied = false;
		await page.click(await shown('.room-head a[href="/app/tasks"]'));
		await shown(".task-index");
		await type(".task-index input", "Cobalt");
		await changed();
		expect(hits).toBeGreaterThan(0);
		expect(find(".task-index")?.textContent).toContain(source.displayName);
		await openSource();
		expect((find("textarea") as HTMLTextAreaElement).value).toBe("");
	});
	test("a refresh started before a page denial cannot restore the segment", async () => {
		const {
			boot,
			config,
			base,
			json,
			source,
			reply,
			openSource,
			changed,
			clickText,
			find,
			page,
		} = fixture();
		const old = Promise.withResolvers<Response>();
		let refresh = false;
		const data = { ...source, messages: [reply], more: true, newer: false };
		await boot("/app/tasks", config, 1440, (path, q) => {
			if (path === base)
				return q.has("before")
					? json({}, 404)
					: refresh
						? old.promise
						: json(data);
		});
		await openSource();
		refresh = true;
		await changed();
		await clickText(".task-content", "Load earlier messages");
		expect(!!find(".work-detail [role=alert]")).toBe(true);
		await page.act(() => old.resolve(json(data)));
		expect(!!find(".work-message, .work-detail textarea")).toBe(false);
	});
	test("a missing Files destination leaves another segment draft intact", async () => {
		const {
			boot,
			config,
			json,
			source,
			reply,
			openSource,
			type,
			clickText,
			shown,
			page,
			find,
		} = fixture();
		const next = {
			...source,
			room: "app:agent.other",
			generation: "f".repeat(64),
			displayName: "Second source",
			name: "other",
			preview: "Other",
			segment: 55,
			message: 55,
		};
		let denied = false;
		await boot("/app/tasks", config, 1440, (path) => {
			if (path === "api/tasks/sources")
				return json({
					entries: denied ? [source] : [source, next],
					more: false,
				});
			if (path === `api/tasks/sources/${encodeURIComponent(next.room)}`)
				return denied
					? json({}, 404)
					: json({
							...next,
							messages: [{ ...reply, room: next.room, id: 55 }],
							more: false,
							newer: false,
						});
		});
		await openSource();
		await type("textarea", "First still authorized");
		await clickText(".task-index", next.displayName);
		await shown('[data-mid="55"]');
		await type("textarea", "Second denied");
		denied = true;
		await page.act(() => navigate("workspace"));
		await shown(".ws-page");
		expect((await shown(".work-back")).getAttribute("href")).toBe("/app/");
		await page.act(() => navigate("tasks"));
		await openSource();
		expect((find("textarea") as HTMLTextAreaElement).value).toBe(
			"First still authorized",
		);
	});
	test("reports during Files and live reading preserve the first message and offset", async () => {
		const {
			boot,
			config,
			base,
			json,
			source,
			reply,
			clickText,
			shown,
			page,
			find,
			changed,
		} = fixture();
		let last = 140;
		await boot("/app/tasks", config, 390, (path, q) => {
			if (path !== base) return;
			const end = q.has("before")
				? Number(q.get("before")) - 1
				: q.has("message")
					? Number(q.get("message"))
					: last;
			const begin = Math.max(41, end - 49);
			const messages = Array.from({ length: end - begin + 1 }, (_, i) => ({
				...reply,
				id: i + begin,
				text: `row #${i + begin}`,
			}));
			return json({ ...source, messages, more: begin > 41, newer: end < last });
		});
		await shown(".task-row");
		await clickText(".task-index", source.displayName);
		await shown('[data-mid="140"]');
		expect(find(".work-message")?.dataset.mid).toBe("91");
		(await shown(".task-content")).scrollTop = 175;
		await page.act(() => navigate("workspace"));
		await shown(".ws-page");
		last++;
		await page.click(await shown(".work-back"));
		await shown('[data-mid="141"]');
		for (const id of [141, 142]) {
			if (id > last) {
				last = id;
				await changed();
				await shown(`[data-mid="${id}"]`);
			}
			expect(find(".work-message")?.dataset.mid).toBe("91");
			expect(find(".task-content")?.scrollTop).toBe(175);
		}
		await clickText(".task-content", "Load earlier messages");
		await shown('[data-mid="41"]');
	});
	for (const width of [390, 1023]) {
		test(`home avatar at ${width} opens work; Back and resize preserve the same composer`, async () => {
			const { boot, config, shown, page, type, find, reply, posts } = fixture();
			await boot("/app/", config, width);
			const composer = await shown("[data-primary] .composer textarea");
			await type(".composer textarea", "keep this draft");
			const picture = await shown(".room-picture");
			picture.focus();
			await page.click(picture);
			expect((await shown(".switcher-panel .task-row")).textContent).toContain(
				reply.text,
			);
			await page.act(() => window.history.back());
			await shown('.switcher[data-state="closed"]');
			expect(document.activeElement === picture).toBe(true);
			await page.act(() => viewport(1024));
			await shown(".split-list .task-row");
			expect(!!find(".room-picture")).toBe(false);
			await page.act(() => {
				// Prime happy-dom's newly subscribed media queries before shrinking.
				window.dispatchEvent(new Event("resize"));
				viewport(width);
			});
			await shown(".room-picture");
			expect(find("[data-primary] .composer textarea") === composer).toBe(true);
			expect((composer as HTMLTextAreaElement).value).toBe("keep this draft");
			expect(posts).toEqual([]);
		});
	}
	for (const width of [1024, 1440]) {
		test(`direct home at ${width} keeps the coordinator beside one searchable work index`, async () => {
			const { boot, config, shown, find, page, taskReads, posts, reply } =
				fixture();
			await boot("/app/", config, width);
			await shown("[data-primary] .composer");
			expect((await shown(".split-list .task-row")).textContent).toContain(
				reply.text,
			);
			expect(!!find(".chat-list, .room-list, .room-picture")).toBe(false);
			expect(
				taskReads.filter((path) => path === "api/tasks/status"),
			).toHaveLength(1);
			expect(
				taskReads.filter((path) => path.startsWith("api/tasks?")),
			).toHaveLength(1);
			await page.act(() => {
				window.dispatchEvent(
					new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
				);
			});
			expect(
				document.activeElement ===
					(await shown(".split-list .work-index input")),
			).toBe(true);
			expect(window.location.pathname).toBe("/app/");
			await page.act(() => tapFrame({ type: "task_status_changed" }));
			expect(
				taskReads.filter((path) => path === "api/tasks/status"),
			).toHaveLength(2);
			expect(
				taskReads.filter((path) => path.startsWith("api/tasks?")),
			).toHaveLength(2);
			expect(posts).toEqual([]);
		});
	}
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
