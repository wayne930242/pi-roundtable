import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { describeDb, requireDatabase } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { boot, principal } from "../testing/task-runs-host.ts";

describeDb("a task Webhook after an entry role change", () => {
	test("a fixed entry gets neither a successor nor a new idle turn; reassignment drains its unread posts", async () => {
		const setup = {
			team: crypto.randomUUID(),
			database: requireDatabase(),
			root: tmpdir(),
		};
		const headers = {
			"x-task-principal": encodeURIComponent(principal("owner")),
		};
		const legacy = await boot(undefined, undefined, setup);
		const retained: {
			id: string;
			path: string;
			name: string;
			idle: boolean;
		}[] = [];
		try {
			for (const [name, idle] of [
				["guide", false],
				["guide", true],
				["scout", false],
			] as const) {
				const task = await legacy.book.create({
					title: `Retained ${name}`,
					assignee: name,
				});
				const created = await rest(legacy, `tasks/${task.id}/webhooks`, {
					headers,
					method: "POST",
					body: JSON.stringify({ name: "Build reports" }),
				});
				expect(created.status).toBe(201);
				const path = new URL(((await created.json()) as { url: string }).url)
					.pathname;
				if (idle) {
					const linked = await legacy.book.change(task, { kind: "newSession" });
					const id = linked.sessions[0]?.conversationId;
					if (!id) throw new Error("missing task link");
					const handle = await legacy.team.taskConversation?.(
						legacy.speaker,
						legacy.book,
						id,
					);
					expect((await handle?.run("Previous duty"))?.ok).toBe(true);
				} else await legacy.book.change(task, { kind: "archive" });
				retained.push({ id: task.id, path, name, idle });
			}
		} finally {
			await legacy.stop();
		}
		const app = await boot(undefined, undefined, {
			...setup,
			fixedEntry: "guide",
		});
		try {
			await expect(
				app.book.create({ assignee: "guide" }),
			).rejects.toMatchObject({ code: "invalid" });
			for (const { id, path, name, idle } of retained) {
				expect(await app.book.get(id)).toMatchObject({
					status: idle ? "open" : "archived",
					assignee: name,
				});
				const post = await fetch(`http://localhost${path}`, {
					unix: app.socket,
					method: "POST",
					body: JSON.stringify({ content: "Check build" }),
				} as never);
				expect(post.status).toBe(204);
				expect(await app.book.get(id)).toMatchObject({
					status: "open",
					assignee: name,
				});
			}
			await until(async () => app.turns.find((t) => t.agent?.name === "scout"));
			expect(app.turns.filter((t) => t.agent?.name === "scout")).toHaveLength(
				1,
			);
			for (const { id, idle, name } of retained) {
				if (name !== "guide") continue;
				const path = `tasks/${id}/webhooks`;
				expect(await (await rest(app, path, { headers })).json()).toMatchObject(
					{ unread: 1 },
				);
				const task = await app.book.get(id);
				if (!task) throw new Error("missing retained task");
				expect(task.sessions).toHaveLength(idle ? 1 : 0);
				await app.book.change(task, { kind: "assign", agent: "scout" });
				const delivered = await until(async () =>
					app.turns.find((t) => t.agent?.task?.taskId === id),
				);
				expect(delivered.agent?.name).toBe("scout");
				expect(await (await rest(app, path, { headers })).json()).toMatchObject(
					{ unread: 0 },
				);
			}
		} finally {
			await app.stop();
		}
		expect(app.turns.filter((t) => t.agent?.name === "guide")).toHaveLength(0);
	}, 20000);
});
