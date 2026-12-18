import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb, useTestLocale } from "pi-roundtable/testing";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";
import { coordinator } from "./standing-draft-fixture.ts";

describeDb("standing draft guidance", () => {
	let app: Awaited<ReturnType<typeof bootHandoff>>;
	let tool: Awaited<ReturnType<typeof coordinator>>;
	beforeAll(async () => {
		useTestLocale({ timeZone: "Pacific/Auckland" });
		app = await bootHandoff({ campaigns: true });
		tool = await coordinator(app);
	}, 30000);
	afterAll(async () => {
		useTestLocale();
		await app?.stop();
	});
	test("the registered review tool names the configured zone", () => {
		expect(tool.description).toContain("Pacific/Auckland");
	});
	test("only a current owner confirming the pinned suggestion learns of its replacement", async () => {
		const task = await app.book.create({ title: "Audit", assignee: "scout" });
		const request = await app.book.requestStanding?.({
			taskId: task.id,
			requestId: crypto.randomUUID(),
		});
		if (!request) throw new Error("missing request");
		const schedules = [{ kind: "once", date: "2099-06-01", time: "08:15" }];
		const body = {
			taskVersion: task.version,
			assignee: "old",
			schedules,
			document: "Draft",
		};
		expect(
			await tool.execute("save", {
				...body,
				action: "review",
				taskId: task.id,
				id: request.id,
				version: 1,
				duplicateCheck: "No match",
			}),
		).not.toMatchObject({ isError: true });
		const sql = app.host.context.database();
		expect(
			await sql`UPDATE agents SET created_at=created_at + interval '1 second' WHERE guild_id=(SELECT team_id FROM ledger_tasks WHERE id=${task.id}) AND name='old' RETURNING name`,
		).toHaveLength(1);
		const confirm = (changes: object = {}, who = "owner") =>
			rest(app, `tasks/${task.id}/standing/requests/${request.id}/confirm`, {
				who,
				headers: { "x-task-principal": encodeURIComponent(app.principal(who)) },
				method: "POST",
				body: JSON.stringify({ ...body, source: null, version: 2, ...changes }),
			});
		for (const [response, status] of [
			[await confirm({}, "other"), 404],
			[await confirm({ version: 1 }), 409],
			[await confirm({ assignee: "missing" }), 400],
		] as const) {
			expect(response.status).toBe(status);
			expect(await response.text()).not.toContain("suggested-knight-replaced");
		}
		const response = await confirm();
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "Invalid task request.",
			reason: "suggested-knight-replaced",
		});
		expect((await app.book.standingRequest?.(request.id))?.status).toBe(
			"pending",
		);
		expect((await confirm({ assignee: "scout" })).status).toBe(200);
	});
});
