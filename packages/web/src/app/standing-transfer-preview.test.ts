import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { unfinished } from "../../web/lib/standing-pages.ts";
import type { TaskTodosView } from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

describeDb("standing transfer preview", () => {
	test("owner preview matches the transferred IDs of a prior, nonwritable outing", async () => {
		const app = await bootHandoff({ campaigns: true });
		try {
			const { book } = app;
			const task = await book.change(
				await book.create({ title: "check", assignee: "scout" }),
				{ kind: "newSession" },
			);
			const cid = task.sessions.at(-1)?.conversationId;
			if (!cid || !app.team.taskConversation) throw new Error("missing outing");
			const session = await app.team.taskConversation(app.speaker, book, cid);
			expect((await session.run("start")).ok).toBe(true);
			const add = (title: string) =>
				book.createTodo?.({ conversationId: cid, title, assignee: "scout" });
			const item = await add("open");
			const done = await add("finished");
			if (!item || !done) throw new Error("missing items");
			app.controls.during = async ({ agent, channel, speaker }) => {
				await app.ledger
					.forTurn({ agent, channel, speaker })
					.completeTodo?.(done, "verified");
			};
			expect((await session.run("finish")).ok).toBe(true);
			delete app.controls.during;
			const changed = await book.change(task, { kind: "assign", agent: "old" });
			const pending = await book.requestStanding?.({
				taskId: task.id,
				requestId: crypto.randomUUID(),
			});
			if (!pending || !book.confirmStanding) throw new Error("missing request");
			const access = async <T>(path: string): Promise<T> => {
				const response = await rest(app, path, {
					who: "owner",
					headers: {
						"x-task-principal": encodeURIComponent(app.principal("owner")),
					},
				});
				expect(response.status).toBe(200);
				return JSON.parse(await response.text());
			};
			const path = `tasks/${task.id}/campaigns/${cid}/todos`;
			expect((await access<TaskTodosView>(path)).todos).toEqual([]);
			expect(
				(await access<TaskTodosView>(`${path}?history=1`)).todos,
			).toHaveLength(2);
			await expect(
				book.reportTodo?.(item, { status: "blocked", text: "stale" }),
			).rejects.toMatchObject({ code: "transition" });
			const rows = await unfinished(
				{ access },
				path,
				new AbortController().signal,
				changed.assignmentVersion !== task.assignmentVersion,
			);
			await book.confirmStanding({
				id: pending.id,
				version: pending.version,
				taskId: task.id,
				taskVersion: changed.version,
				source: cid,
				assignee: "old",
				document: "continue",
				schedules: [{ kind: "once", date: "2099-02-01", time: "08:00" }],
			});
			const moved = await access<TaskTodosView>(`tasks/${task.id}/todos`);
			expect(moved.todos.map((t) => t.id)).toEqual([item.id]);
			expect(rows.map((t) => t.id)).toEqual(moved.todos.map((t) => t.id));
		} finally {
			await app.stop();
		}
	}, 30000);
});
