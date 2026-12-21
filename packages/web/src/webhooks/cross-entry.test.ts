import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { describeDb, requireDatabase } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { boot, principal } from "../testing/task-runs-host.ts";

describeDb("a task Webhook after an entry role change", () => {
	test("reopens but does not start a successor for a fixed entry", async () => {
		const setup = {
			team: crypto.randomUUID(),
			database: requireDatabase(),
			root: tmpdir(),
		};
		const headers = {
			"x-task-principal": encodeURIComponent(principal("owner")),
		};
		const legacy = await boot(undefined, undefined, setup);
		const retained: { id: string; path: string; name: string }[] = [];
		try {
			for (const name of ["guide", "scout"]) {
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
				await legacy.book.change(task, { kind: "archive" });
				retained.push({ id: task.id, path, name });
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
			for (const { id, path, name } of retained) {
				expect(await app.book.get(id)).toMatchObject({
					status: "archived",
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
			const pending = await rest(app, `tasks/${retained[0]?.id}/webhooks`, {
				headers,
			});
			expect(await pending.json()).toMatchObject({ unread: 1 });
			expect(
				(await app.book.get(retained[0]?.id ?? ""))?.sessions,
			).toHaveLength(0);
		} finally {
			await app.stop();
		}
		expect(app.turns.filter((t) => t.agent?.name === "guide")).toHaveLength(0);
	}, 20000);
});
