import { expect, test } from "bun:test";
import type { TaskStatusCardView } from "../src/api-types.ts";
import type { BoardFixture } from "./task-board.test.tsx";

const json = (value: unknown, status = 200) => Response.json(value, { status });

/** Same mounted App and wire stand-ins as task-board.test, with delays at the ledger boundary. */
export function recoveryCases(fixture: () => BoardFixture) {
	test("an inconsistent exact link never exposes a start button, a file or the first-message composer", async () => {
		const { page, setBook, task, link, boot, button, field, gets } = fixture();
		setBook([task({ sessions: [{ ...link("B"), agent: "different" }] })]);
		await boot("B");
		expect(page.container.textContent).toContain("Task unavailable.");
		expect(button("Start")).toBeNull();
		expect(field()).toBeNull();
		expect(gets.some((url) => url.includes("/history?"))).toBe(false);
	});
	test("a restored knight waits for input and resumes the selected conversation, not the latest one", async () => {
		const {
			boot,
			changed,
			click,
			field,
			link,
			posts,
			setBook,
			setPost,
			setRead,
			task,
			type,
			button,
		} = fixture();
		const first = link("first");
		setBook([task({ sessions: [first, link("latest")] })]);
		const card: TaskStatusCardView = {
			...first,
			title: "Write copy",
			placement: 1,
			placedAt: first.createdAt,
			updatedAt: first.createdAt,
			status: "writing",
			readOnly: false,
			revision: 2,
		};
		setRead((url) =>
			url === "api/tasks/status" ? json({ cards: [card] }) : undefined,
		);
		await boot("first");
		// Words can be written while the knight works, and are not sent into its turn.
		await type("Later");
		expect(button("Send")?.disabled).toBe(true);
		await type("");
		card.status = "stopped";
		card.readOnly = true;
		card.revision++;
		await changed();
		expect(field()).toBeNull();
		card.readOnly = false;
		card.revision++;
		await changed();
		expect(field()?.readOnly).toBe(false);
		expect(posts).toEqual([]);
		setPost(() => json({ session: first, version: 5, status: "answered" }));
		await type("Continue here");
		await click("Send");
		expect(posts).toEqual([
			{
				path: "api/tasks/brief/sessions/first/send",
				body: {
					version: 5,
					assignmentVersion: 3,
					text: "Continue here",
					requestId: expect.any(String),
				},
			},
		]);
	});
	test("an allocation finishing after a principal change cannot navigate or launch a turn", async () => {
		const { page, setBook, task, link, boot, click, setPost, posts, ready } =
			fixture();
		setBook([task({ sessions: [] })]);
		const late = Promise.withResolvers<Response>();
		setPost(() => late.promise);
		await boot("task:brief");
		await click("Start");
		setBook([]);
		await page.act(() => ready("another"));
		await page.act(() =>
			late.resolve(json({ session: link("new"), version: 6 })),
		);
		expect(posts).toHaveLength(1);
		expect(window.location.pathname).toBe("/app/tasks/task%3Abrief");
		expect(page.container.textContent).not.toContain("Write copy");
	});
	test("another tab changes the login before the first send, without a new ready frame", async () => {
		const {
			page,
			setBook,
			task,
			link,
			boot,
			type,
			click,
			setPost,
			posts,
			switchLogin,
			find,
			changed,
		} = fixture();
		const delayed = Promise.withResolvers<Response>();
		setBook([task({ title: "", description: "", handoff: "", sessions: [] })]);
		setPost(({ path }) =>
			path.endsWith("/sessions") ? delayed.promise : json({}, 409),
		);
		await boot("task:brief");
		await type("First sentence");
		await click("Send");
		expect(posts).toHaveLength(1);
		switchLogin("another");
		await page.act(() =>
			delayed.resolve(json({ session: link("new"), version: 6 })),
		);
		expect(posts).toHaveLength(1);
		expect(find(".task-workspace") !== null).toBe(false);
		expect(page.container.textContent).toContain("Task unavailable.");
		await changed();
		expect(posts).toHaveLength(1);
	});
	test("another tab changes the login while a creation form is open", async () => {
		const { page, boot, type, switchLogin, find, click, posts } = fixture();
		await boot();
		await click("New task");
		await type("Private title", "dialog input");
		const form = find("dialog[open] .new-task");
		expect(form?.querySelector("input")?.value).toBe("Private title");
		switchLogin("another");
		await click("Keep for later");
		expect(posts).toHaveLength(0);
		expect(form?.isConnected).toBe(false);
		expect(find("dialog[open], .new-task, .task-workspace") !== null).toBe(
			false,
		);
		expect(page.container.textContent).toContain("Task unavailable.");
	});
	test("another tab changes the login before search, without a new ready frame", async () => {
		const { page, boot, type, switchLogin, find, setBook, task } = fixture();
		await boot("B");
		expect(page.container.textContent).toContain("Reply B");
		switchLogin("another");
		setBook([task({ title: "Different private task" })]);
		await type("search", ".task-index input");
		expect(find(".task-workspace") !== null).toBe(false);
		expect(page.container.textContent).not.toContain("Reply B");
		expect(page.container.textContent).not.toContain("Different private task");
	});
	for (const outcome of ["start", "conflict", "lost"]) {
		test(`an unlinked draft survives ${outcome} without silently choosing a destination`, async () => {
			const {
				task,
				link,
				boot,
				click,
				field,
				type,
				posts,
				setBook,
				setPost,
				go,
			} = fixture();
			const session = link("new");
			setBook([task({ sessions: [] })]);
			setPost(({ path }) => {
				if (path.endsWith("/sessions")) {
					setBook([task({ version: 6, sessions: [session] })]);
					if (outcome === "conflict") return json({}, 409);
					if (outcome === "lost") throw new Error("Lost response");
					return json({ session, version: 6 });
				}
				return json({ session, version: 6, status: "answered" });
			});
			await boot("task:brief");
			await type("Not the handoff");
			await click(outcome === "start" ? "Start" : "Send");
			expect(field()?.value).toBe("");
			await go();
			await go("new");
			await click("Restore draft");
			expect(field()?.value).toBe("Not the handoff");
			expect(posts).toHaveLength(outcome === "start" ? 2 : 1);
			expect(posts.every((entry) => entry.body.text === undefined)).toBe(true);
		});
	}
	for (const status of ["answered", "failed", "stopped"]) {
		test(`a late allocation and ${status} first turn preserve the next draft`, async () => {
			const {
				page,
				task,
				link,
				boot,
				click,
				changed,
				field,
				type,
				posts,
				setBook,
				setPost,
				find,
				go,
			} = fixture();
			const allocation = Promise.withResolvers<Response>();
			const turn = Promise.withResolvers<Response>();
			const session = link("new");
			setBook([task({ sessions: [] })]);
			setPost(({ path }) =>
				path.endsWith("/sessions") ? allocation.promise : turn.promise,
			);
			await boot("task:brief");
			await type("First text");
			await click("Send");
			setBook([task({ version: 6, sessions: [session] })]);
			await changed();
			expect(field()?.value).toBe("");
			await type("Next draft");
			await page.act(() => allocation.resolve(json({ session, version: 6 })));
			await page.act(() =>
				turn.resolve(
					json({
						session,
						version: 6,
						status,
						...(status === "stopped" && { unsaved: true }),
					}),
				),
			);
			expect(posts.map(({ body }) => body.text)).toEqual([
				undefined,
				"First text",
			]);
			expect(field()?.value).toBe("Next draft");
			if (status === "stopped") {
				setBook([task({ version: 7, sessions: [session, link("B")] })]);
				await changed();
				await go("B");
				expect(find(".task-unlinked")).toBeNull();
				await go("new");
			}
			if (status !== "answered") {
				expect(find(".task-unlinked")?.textContent).toContain("First text");
				await type("");
				await click("Restore draft");
				expect(field()?.value).toBe("First text");
			} else expect(find(".task-unlinked")).toBeNull();
		});
	}
	test("a late allocation does not replace a send already pending on the published link", async () => {
		const {
			page,
			task,
			link,
			boot,
			click,
			changed,
			field,
			type,
			posts,
			setBook,
			setPost,
		} = fixture();
		const allocation = Promise.withResolvers<Response>();
		const turn = Promise.withResolvers<Response>();
		const session = link("new");
		setBook([task({ sessions: [] })]);
		setPost(({ path }) =>
			path.endsWith("/sessions") ? allocation.promise : turn.promise,
		);
		await boot("task:brief");
		await type("Unlinked text");
		await click("Send");
		setBook([task({ version: 6, sessions: [session] })]);
		await changed();
		await type("Linked text");
		await click("Send");
		await page.act(() => allocation.resolve(json({ session, version: 6 })));
		await page.act(() =>
			turn.resolve(json({ session, version: 6, status: "answered" })),
		);
		expect(posts.map(({ body }) => body.text)).toEqual([
			undefined,
			"Linked text",
		]);
		expect(field()?.value).toBe("");
		await click("Restore draft");
		expect(field()?.value).toBe("Unlinked text");
	});
	for (const width of [390, 1440]) {
		test(`a previous assignment has a safe way back to its unstarted replacement at ${width}px`, async () => {
			const { task, link, boot, click, field, setBook, posts, find } =
				fixture();
			const prior = window.innerWidth;
			window.innerWidth = width;
			try {
				setBook([task({ sessions: [link("previous", 1)] })]);
				await boot("previous");
				expect(field()).toBeNull();
				await click("Current assignment");
				expect(find(".turns .message")).toBeNull();
				expect(field()?.value).toBe("");
				expect(find(".page-lead .lead-act")?.textContent).toBe("Start");
				expect(posts).toEqual([]);
			} finally {
				window.innerWidth = prior;
			}
		});
	}
	for (const outcome of ["send", "resume", "lost"]) {
		test(`uncertain ${outcome} delivery retains the message without claiming it was never recorded`, async () => {
			const {
				task,
				link,
				boot,
				click,
				field,
				type,
				setBook,
				setPost,
				posts,
				find,
			} = fixture();
			setBook([task({ status: outcome === "resume" ? "completed" : "open" })]);
			setPost(() => {
				if (outcome === "lost") throw new Error("No response");
				return json({ session: link("B"), status: "failed", version: 5 });
			});
			await boot("B");
			await type("Did it arrive?");
			await click("Send");
			expect(posts).toHaveLength(1);
			expect(field()?.value).toBe("Did it arrive?");
			expect(find('.composer [role="alert"]')?.textContent).toContain(
				"Check the conversation",
			);
		});
	}
	test("a lost create response asks for a check before a second submission", async () => {
		const { boot, click, type, setPost, posts, find } = fixture();
		setPost(() => {
			throw new Error("No response");
		});
		await boot();
		await click("New task");
		await type("One task", "dialog input");
		await click("Keep for later");
		expect(posts).toHaveLength(1);
		expect(find('dialog [role="alert"]')?.textContent).toContain(
			"Check the task list",
		);
	});
	test("an invalidation during a delayed read still publishes that history and catches up", async () => {
		const { page, boot, changed, setRead, link, message, find, field } =
			fixture();
		const late = Promise.withResolvers<Response>();
		const later = Promise.withResolvers<Response>();
		const session = link("B");
		let reads = 0;
		setRead((url) => {
			if (!url.includes("/B/history?")) return;
			reads++;
			if (reads === 1) return json({ session, messages: [message("First")] });
			return reads === 2 ? late.promise : later.promise;
		});
		await boot("B");
		await changed();
		await changed();
		await page.act(() =>
			late.resolve(
				json({ session, messages: [message("First"), message("Second")] }),
			),
		);
		expect(find(".turns")?.textContent).toContain("Second");
		expect(field()).not.toBeNull();
		await page.act(() =>
			later.resolve(
				json({ session, messages: [message("Second"), message("Updated")] }),
			),
		);
		expect(find(".turns")?.textContent).toContain("Updated");
	});
	test("a list started before creation cannot drop the new task or its open draft", async () => {
		const {
			page,
			boot,
			task,
			click,
			changed,
			type,
			find,
			setRead,
			setBook,
			setPost,
		} = fixture();
		const stale = Promise.withResolvers<Response>();
		const fresh = Promise.withResolvers<Response>();
		const entry = task({ title: "New entry", sessions: [] });
		let lists = 0;
		setBook([]);
		await boot();
		setRead((url) => {
			if (url === "api/tasks?previews=1&limit=100&status=open")
				return ++lists === 1 ? stale.promise : fresh.promise;
		});
		setPost(() => {
			setBook([entry]);
			return json(entry);
		});
		await changed();
		expect(lists).toBe(1);
		await click("New task");
		await type(entry.title, "dialog input");
		await click("Keep for later");
		await page.click(find(".column-row"));
		await click("Task actions");
		await click("Edit task");
		await type("Keep this edit", "dialog input");
		const checkDraft = () => {
			expect(find(".page-lead h2")?.textContent).toBe(entry.title);
			expect((find("dialog input") as HTMLInputElement | null)?.value).toBe(
				"Keep this edit",
			);
		};
		checkDraft();
		await page.act(() => stale.resolve(json({ tasks: [], rules: [] })));
		expect(lists).toBe(2);
		checkDraft();
		await page.act(() => fresh.resolve(json({ tasks: [entry], rules: [] })));
		checkDraft();
	});
	test("a late metadata response cannot close a newly opened draft on another task", async () => {
		const { page, task, boot, go, click, type, setBook, setPost, find } =
			fixture();
		const late = Promise.withResolvers<Response>();
		setBook([task(), task({ id: "other", title: "Other", sessions: [] })]);
		setPost(() => late.promise);
		await boot("B");
		await click("Task actions");
		await click("Edit task");
		await click("Save");
		await go("task:other");
		await click("Task actions");
		await click("Edit task");
		await type("Do not close", "dialog input");
		await page.act(() => late.resolve(json(task({ version: 6 }))));
		expect((find("dialog input") as HTMLInputElement | null)?.value).toBe(
			"Do not close",
		);
	});
	test("a refused metadata update keeps its fields through a newer revision", async () => {
		const { boot, click, type, page, posts, setPost, setBook, task } =
			fixture();
		await boot("B");
		await click("Task actions");
		await click("Edit task");
		await type("Keep this", "dialog input");
		setPost(() => {
			setBook([task({ version: 8 })]);
			return json({}, 409);
		});
		await click("Save");
		expect(
			page.container.querySelector<HTMLInputElement>("dialog input")?.value,
		).toBe("Keep this");
		expect(posts).toHaveLength(1);
		setPost(() => json(task({ version: 9, title: "Keep this" })));
		await click("Save");
		expect(posts.at(-1)?.body.version).toBe(8);
		expect(page.container.textContent).toContain("Keep this");
	});
}
