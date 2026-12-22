import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import type { TaskHistoryView } from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { boot } from "../testing/task-runs-host.ts";

describeDb("a task conversation read back from its newest message", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		app = await boot();
	}, 30_000);
	afterAll(async () => app?.stop());

	test("pages meet without a gap, each oldest first, and one direction at a time is asked for", async () => {
		const made = await app.book.create({ assignee: "scout" });
		const task = await app.book.change(made, { kind: "newSession" });
		const id = task.sessions.at(-1)?.conversationId;
		const route = `tasks/${task.id}/sessions/${id}`;
		for (const text of ["one", "two", "three"])
			await rest(app, `${route}/send`, {
				method: "POST",
				body: JSON.stringify({
					version: task.version,
					assignmentVersion: task.assignmentVersion,
					text,
				}),
			});
		const read = async (query: string) =>
			(await (
				await rest(app, `${route}/history?${query}`)
			).json()) as TaskHistoryView;
		const all = (await read("limit=50")).messages.map((one) => one.id);
		expect(all).toHaveLength(6);

		const newest = await read("latest=1&limit=4");
		expect(newest.messages.map((one) => one.id)).toEqual(all.slice(2));
		expect(newest.earlier).toBe(all[2]);
		expect(newest).not.toHaveProperty("next");
		const older = await read(`before=${newest.earlier}&limit=4`);
		expect(older.messages.map((one) => one.id)).toEqual(all.slice(0, 2));
		expect(older).not.toHaveProperty("earlier");
		expect(await read("latest=1&limit=6")).not.toHaveProperty("earlier");

		for (const query of [
			"latest=0",
			"latest=",
			"before=",
			"before=missing",
			`latest=1&before=${all[2]}`,
			`after=${all[0]}&before=${all[2]}`,
			"latest=1&latest=1",
			"newest=1",
		])
			expect((await rest(app, `${route}/history?${query}`)).status).toBe(400);
	});
});
