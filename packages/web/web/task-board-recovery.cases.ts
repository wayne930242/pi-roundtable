import { expect, test } from "bun:test";
import type { BoardFixture } from "./task-board.test.tsx";

const json = (value: unknown, status = 200) => Response.json(value, { status });

/** Same mounted App and wire stand-ins as task-board.test, with delays at the ledger boundary. */
export function recoveryCases(fixture: () => BoardFixture) {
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
			await click(outcome === "start" ? "Start knight" : "Send");
			expect(field()?.value).toBe("");
			await go();
			await go("new");
			await click("Restore draft");
			expect(field()?.value).toBe("Not the handoff");
			expect(posts).toHaveLength(outcome === "start" ? 2 : 1);
			expect(posts.every((entry) => entry.body.text === undefined)).toBe(true);
		});
	}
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
				expect(find(".task-history")).toBeNull();
				expect(field()?.value).toBe("");
				expect(find(".task-start")?.textContent).toBe("Start knight");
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
			await click(outcome === "resume" ? "Reopen and send" : "Wake and send");
			expect(posts).toHaveLength(1);
			expect(field()?.value).toBe("Did it arrive?");
			expect(find('.task-footer [role="alert"]')?.textContent).toContain(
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
		await click("Blank task");
		await type("One task", "dialog textarea");
		await click("Create");
		expect(posts).toHaveLength(1);
		expect(find('dialog [role="alert"]')?.textContent).toContain(
			"Check the task list",
		);
	});
	test("an invalidation during a delayed second page still publishes that history and catches up", async () => {
		const { page, boot, changed, setRead, link, message, find, field } =
			fixture();
		const late = Promise.withResolvers<Response>();
		const later = Promise.withResolvers<Response>();
		const session = link("B");
		let pages = 0;
		setRead((url) => {
			if (!url.includes("/B/history?")) return;
			if (url.includes("after="))
				return ++pages === 1 ? late.promise : later.promise;
			return json({ session, messages: [message("First")], next: "cursor" });
		});
		await boot("B");
		await changed();
		await changed();
		await page.act(() =>
			late.resolve(json({ session, messages: [message("Second")] })),
		);
		expect(find(".task-history")?.textContent).toContain("Second");
		expect(field()).not.toBeNull();
		await page.act(() =>
			later.resolve(json({ session, messages: [message("Updated")] })),
		);
		expect(find(".task-history")?.textContent).toContain("Updated");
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
}
