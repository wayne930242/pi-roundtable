import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";
import type { CreatedWebhookView } from "./types.ts";

describeDb("task webhooks on a campaign host", () => {
	test("continue the latest dispatch, not the last link; a closing never sends the next post back to an older campaign", async () => {
		const app = await bootHandoff({ campaigns: true });
		try {
			const { book, team, speaker } = app;
			const first = await book.change(
				await book.create({ assignee: "scout" }),
				{
					kind: "newSession",
				},
			);
			const task = await book.change(first, { kind: "newSession" });
			const [late, early] = task.sessions;
			if (!early || !late || !team.taskConversation)
				throw new Error("missing links");
			const older = await team.taskConversation(
				speaker,
				book,
				early.conversationId,
			);
			const latest = await team.taskConversation(
				speaker,
				book,
				late.conversationId,
			);
			expect((await older.run("Previous campaign")).ok).toBe(true);
			expect((await latest.run("Current campaign")).ok).toBe(true);
			const route = `tasks/${task.id}/webhooks`;
			const headers = { "x-task-principal": encodeURIComponent(app.owner) };
			const response = await rest(app, route, {
				headers,
				method: "POST",
				body: JSON.stringify({ name: "Reports" }),
			});
			expect(response.status).toBe(201);
			const { url } = (await response.json()) as CreatedWebhookView;
			const sql = app.host.context.database();
			async function deliver(content: string) {
				const posted = await fetch(`http://localhost${new URL(url).pathname}`, {
					unix: app.socket,
					method: "POST",
					body: JSON.stringify({ content }),
				} as never);
				expect(posted.status).toBe(204);
				const turn = await until(async () =>
					app.turns.find((t) => t.text.includes(content)),
				);
				await until(async () => {
					const [main] =
						await sql`SELECT 1 FROM ledger_task_mains WHERE task_id=${task.id}`;
					return main ? undefined : true;
				});
				expect(
					await (await rest(app, route, { headers })).json(),
				).toMatchObject({ unread: 0 });
				expect(turn.provenance).toBe("handoff");
				return turn.channel;
			}
			expect(await deliver("first report")).toBe(latest.channel);
			expect(await deliver("second report")).toBe(latest.channel);
			expect(await book.get(task.id)).toEqual(task);
			const report = { result: "Done", evidence: "Build log", unfinished: [] };
			app.controls.during = async ({ agent, channel, speaker }) => {
				await app.ledger
					.forTurn({ agent, channel, speaker })
					.closeCampaign?.(report);
			};
			expect((await latest.run("Finish")).ok).toBe(true);
			app.controls.during = undefined;
			expect(await book.closing?.(task.id, late.conversationId)).toMatchObject(
				report,
			);
			const successor = await deliver("after closing");
			expect(successor).not.toBe(latest.channel);
			expect(successor).not.toBe(older.channel);
			expect(await deliver("another report")).toBe(successor);
			expect((await book.get(task.id))?.sessions).toHaveLength(3);
		} finally {
			await app.stop();
		}
	}, 15_000);
});
