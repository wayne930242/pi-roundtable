import { expect, test } from "bun:test";
import type { BoardFixture } from "./task-board.test.tsx";

const sessions = "api/tasks/brief/sessions";
const json = (value: unknown, status = 200) => Response.json(value, { status });

export function stopCases(fixture: () => BoardFixture) {
	test("a failed first send leaves the draft on the prepared chat; retry uses a fresh request, not a second chat", async () => {
		const { setBook, task, link, setPost, boot, type, click, field, posts } =
			fixture();
		setBook([task({ sessions: [] })]);
		const fresh = link("new");
		setPost(({ path: url }) => {
			if (url === sessions) {
				setBook([task({ version: 6, sessions: [fresh] })]);
				return json({ session: fresh, version: 6 });
			}
			return json({}, 409);
		});
		await boot("task:brief");
		await type("Custom text");
		await click("Send");
		expect(field()?.value).toBe("Custom text");
		expect(posts).toHaveLength(2);
		setPost(() => json({ session: fresh, version: 6, status: "answered" }));
		await click("Send");
		const original = posts[1];
		if (!original) throw new Error("Missing first submission");
		expect(posts[2]).toEqual({
			path: original.path,
			body: { ...original.body, requestId: expect.any(String) },
		});
		expect(posts[2]?.body.requestId).not.toBe(original.body.requestId);
		expect(field()?.value).toBe("");
	});

	for (const action of ["first", "send", "start", "resume"]) {
		test(`Stop targets the ${action} submission even before status arrives`, async () => {
			const {
				setBook,
				task,
				link,
				setPost,
				boot,
				type,
				click,
				posts,
				page,
				button,
			} = fixture();
			const pending = Promise.withResolvers<Response>();
			const allocate = action === "first" || action === "start";
			const session = link(allocate ? "new" : "B");
			if (allocate) setBook([task({ sessions: [] })]);
			if (action === "resume") setBook([task({ status: "completed" })]);
			setPost(({ path }) => {
				if (path === sessions) {
					setBook([task({ version: 6, sessions: [session] })]);
					return json({ session, version: 6 });
				}
				return path.endsWith("/stop")
					? json({ stopped: true })
					: pending.promise;
			});
			await boot(allocate ? "task:brief" : "B");
			try {
				if (action !== "start") await type("Work");
				await click(
					action === "start"
						? "Start knight"
						: action === "first"
							? "Send"
							: action === "send"
								? "Wake and send"
								: "Reopen and send",
				);
				const turn = posts.at(-1);
				expect(turn?.path).toBe(
					`${sessions}/${session.conversationId}/${action === "first" ? "send" : action}`,
				);
				expect(button("Stop")).not.toBeNull();
				await click("Stop");
				expect(posts.at(-1)?.path).toBe(
					`${sessions}/${session.conversationId}/stop`,
				);
				expect([turn?.body.requestId, posts.at(-1)?.body.requestId]).toEqual([
					expect.any(String),
					expect.any(String),
				]);
				expect(posts.at(-1)?.body.requestId).toBe(turn?.body.requestId);
			} finally {
				await page.act(() =>
					pending.resolve(json({ session, version: 6, status: "stopped" })),
				);
			}
		});
	}

	for (const action of ["first", "send", "resume"]) {
		test(`${action}: only an unsaved Stop restores editable text without retry`, async () => {
			const {
				boot,
				task,
				link,
				setBook,
				setPost,
				type,
				click,
				posts,
				field,
				find,
			} = fixture();
			const session = link(action === "first" ? "new" : "B");
			if (action === "first") setBook([task({ sessions: [] })]);
			if (action === "resume") setBook([task({ status: "completed" })]);
			setPost(({ path }) => {
				setBook([task({ version: 6, sessions: [session] })]);
				return path === sessions
					? json({ session, version: 6 })
					: json({ session, version: 6, status: "stopped", unsaved: true });
			});
			await boot(action === "first" ? "task:brief" : "B");
			const text = "  Keep\nthis  ";
			await type(text);
			await click(
				action === "first"
					? "Send"
					: action === "send"
						? "Wake and send"
						: "Reopen and send",
			);
			expect(field()?.value).toBe(text);
			expect(field()?.readOnly).toBe(false);
			expect(find('[role="alert"]')?.textContent).toBeUndefined();
			await type("Edited");
			expect(field()?.value).toBe("Edited");
			expect(posts).toHaveLength(action === "first" ? 2 : 1);
			setPost(() => json({ session, version: 6, status: "stopped" }));
			await click(action === "first" ? "Send" : "Wake and send");
			expect(field()?.value).toBe("");
			expect(posts.at(-1)?.body.text).toBe("Edited");
		});
	}

	for (const switchOwner of [false, true]) {
		test(`late unsaved Stop follows only its conversation (change owner: ${switchOwner})`, async () => {
			const {
				boot,
				link,
				setPost,
				type,
				click,
				posts,
				field,
				ready,
				go,
				page,
			} = fixture();
			const pending = Promise.withResolvers<Response>();
			setPost(() => pending.promise);
			await boot("B");
			await type("Private");
			await click("Wake and send");
			if (switchOwner) await page.act(() => ready("other"));
			else await go("A /?#");
			await type("Newer");
			await page.act(() =>
				pending.resolve(
					json({
						session: link("B"),
						version: 5,
						status: "stopped",
						unsaved: true,
					}),
				),
			);
			expect(field()?.value).toBe("Newer");
			if (switchOwner) await page.act(() => ready("owner"));
			else await go("B");
			expect(field()?.value).toBe(switchOwner ? "" : "Private");
			expect(posts).toHaveLength(1);
		});
	}

	test("a reloaded page uses the displayed request, even when its replacement has the same revision", async () => {
		const { boot, link, posts, setRead, setPost, changed, click } = fixture();
		const session = link("B");
		const card = {
			...session,
			status: "running",
			revision: 1,
			placement: 1,
			placedAt: session.createdAt,
			updatedAt: session.createdAt,
			title: "Copy",
			readOnly: false,
			requestId: crypto.randomUUID(),
		};
		setRead((url) =>
			url === "api/tasks/status" ? json({ cards: [card] }) : undefined,
		);
		setPost(() => json({ stopped: false }));
		await boot("B");
		const first = card.requestId;
		card.requestId = crypto.randomUUID();
		await click("Stop");
		await changed();
		await click("Stop");
		expect(posts.map((p) => p.body.requestId)).toEqual([first, card.requestId]);
	});
}
