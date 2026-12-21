import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";
import type { CreatedWebhookView } from "./types.ts";

async function pair(campaigns: boolean, mixed = false) {
	const app = await bootHandoff({ campaigns });
	try {
		const { book, team, speaker } = app;
		const sql = app.host.context.database();
		const first = await book.change(await book.create({ assignee: "scout" }), {
			kind: "newSession",
		});
		const task = await book.change(first, { kind: "newSession" });
		const [one, two] = mixed ? [...task.sessions].reverse() : task.sessions;
		if (!one || !two || !team.taskConversation)
			throw new Error("missing links");
		// A host that opts in retains the legacy links created before the switch.
		if (mixed)
			await sql`UPDATE ledger_events SET campaign_enabled=false WHERE conversation_id=${two.conversationId}`;
		const older = await team.taskConversation(
			speaker,
			book,
			one.conversationId,
		);
		const newer = await team.taskConversation(
			speaker,
			book,
			two.conversationId,
		);
		expect((await older.run("Earlier work")).ok).toBe(true);
		const response = await rest(app, `tasks/${task.id}/webhooks`, {
			headers: { "x-task-principal": encodeURIComponent(app.owner) },
			method: "POST",
			body: JSON.stringify({ name: "Reports" }),
		});
		expect(response.status).toBe(201);
		const { url } = (await response.json()) as CreatedWebhookView;
		async function post() {
			const posted = await fetch(`http://localhost${new URL(url).pathname}`, {
				unix: app.socket,
				method: "POST",
				body: JSON.stringify({ content: "incoming report" }),
			} as never);
			expect(posted.status).toBe(204);
		}
		async function delivered() {
			const turn = await until(async () =>
				app.turns.find((t) => t.text.includes("incoming report")),
			);
			await until(async () => {
				const [main] =
					await sql`SELECT 1 FROM ledger_task_mains WHERE task_id=${task.id}`;
				return main ? undefined : true;
			});
			expect(turn.provenance).toBe("handoff");
			return turn.channel;
		}
		return { app, task, older, newer, id: two.conversationId, post, delivered };
	} catch (error) {
		await app.stop();
		throw error;
	}
}

describeDb("latest task webhook destination", () => {
	for (const prior of [false, true]) {
		test(`cancelling a saved input before dispatch does not move the destination (prior work: ${prior})`, async () => {
			const { app, older, newer, id, post, delivered } = await pair(false);
			try {
				if (prior) {
					expect((await newer.run("Earlier dispatch")).ok).toBe(true);
					expect((await older.run("Latest dispatch")).ok).toBe(true);
				}
				const { startRun } = app.book;
				app.book.startRun = async (key) => {
					const lease = await startRun(key);
					expect(await newer.stop()).toBe(true);
					return lease;
				};
				expect((await newer.run("Cancelled input")).ok).toBe(false);
				app.book.startRun = startRun;
				expect((await app.book.history(id))?.messages.at(-1)?.text).toBe(
					"Cancelled input",
				);
				expect(
					app.turns.some((turn) => turn.text.includes("Cancelled input")),
				).toBe(false);
				await post();
				expect(await delivered()).toBe(older.channel);
			} finally {
				await app.stop();
			}
		}, 15_000);
	}
	for (const mode of ["legacy", "campaign", "mixed"]) {
		for (const stopped of [false, true]) {
			test(`${mode}: a ${stopped ? "stopped" : "failed"} first turn supersedes earlier idle work`, async () => {
				const { app, task, older, newer, id, post, delivered } = await pair(
					mode !== "legacy",
					mode === "mixed",
				);
				try {
					const running = newer.run("hold-open");
					const finish = await until(async () =>
						app.pending.get(newer.channel),
					);
					if (stopped) expect(await newer.stop()).toBe(true);
					else finish({ ok: false, error: new Error("failed") });
					app.pending.delete(newer.channel);
					expect((await running).ok).toBe(false);
					expect(
						(await app.book.history(id))?.messages.map((m) => m.role),
					).toEqual(["user"]);
					await post();
					const channel = await delivered();
					expect(channel).not.toBe(older.channel);
					expect(channel).not.toBe(newer.channel);
					expect((await app.book.get(task.id))?.sessions).toHaveLength(3);
					expect(app.turns).toHaveLength(3);
				} finally {
					await app.stop();
				}
			}, 15_000);
		}
	}
});
