import { expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { until } from "../testing/app-fixture.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";
import type { CreatedWebhookView } from "./types.ts";

const modes = ["legacy", "campaign"] as const;
type Mode = (typeof modes)[number];
type Pair = Awaited<ReturnType<typeof pair>>;

async function pair(previous: Mode, target: Mode) {
	const app = await bootHandoff({
		campaigns: previous === "campaign" || target === "campaign",
	});
	try {
		const { book, team, speaker } = app;
		const sql = app.host.context.database();
		const first = await book.change(await book.create({ assignee: "scout" }), {
			kind: "newSession",
		});
		const task = await book.change(first, { kind: "newSession" });
		// The legacy link predates opt-in, but either link can run first.
		const [firstLink, secondLink] = task.sessions;
		if (!firstLink || !secondLink || !team.taskConversation)
			throw new Error("missing links");
		if (previous !== target)
			await sql`UPDATE ledger_events SET campaign_enabled=false WHERE conversation_id=${firstLink.conversationId}`;
		const [one, two] =
			previous === "campaign" && target === "legacy"
				? [secondLink, firstLink]
				: [firstLink, secondLink];
		const older = await team.taskConversation(
			speaker,
			book,
			one.conversationId,
		);
		const id = two.conversationId;
		const newer = await team.taskConversation(speaker, book, id);
		const response = await rest(app, `tasks/${task.id}/webhooks`, {
			headers: { "x-task-principal": encodeURIComponent(app.owner) },
			method: "POST",
			body: JSON.stringify({ name: "Reports" }),
		});
		expect(response.status).toBe(201);
		const { url } = (await response.json()) as CreatedWebhookView;
		async function deliver() {
			const posted = await fetch(`http://localhost${new URL(url).pathname}`, {
				unix: app.socket,
				method: "POST",
				body: JSON.stringify({ content: "incoming report" }),
			} as never);
			expect(posted.status).toBe(204);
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
		async function witness(requestId: string) {
			const [row] =
				await sql`SELECT dispatch_turn_id, progress_after FROM ledger_turn_requests
				WHERE conversation_id=${id} AND request_id=${requestId}`;
			return row;
		}
		return { app, task, older, newer, id, deliver, witness };
	} catch (error) {
		await app.stop();
		throw error;
	}
}

async function refuse(
	{ app, newer, id, witness }: Pair,
	action: "cancel" | "veto",
) {
	const { startRun } = app.book;
	let published = false;
	app.book.startRun = async (key) => {
		const lease = await startRun(key);
		published = true;
		if (action === "cancel") expect(await newer.stop()).toBe(true);
		return lease;
	};
	const request = crypto.randomUUID();
	const run = newer.run(
		"Cancelled input",
		undefined,
		() => published && action === "veto",
		request,
	);
	if (action === "cancel")
		expect(await run).toMatchObject({ ok: false, stopped: true });
	else await expect(run).rejects.toThrow();
	app.book.startRun = startRun;
	expect(published).toBe(true);
	expect((await app.book.history(id))?.messages.at(-1)?.text).toBe(
		"Cancelled input",
	);
	expect(app.turns.some((t) => t.text.includes("Cancelled input"))).toBe(false);
	expect(await witness(request)).toEqual({
		dispatch_turn_id: null,
		progress_after: null,
	});
}

async function dispatch(
	{ app, newer, id }: Pair,
	outcome: "failed" | "stopped" | "answered",
) {
	const request = crypto.randomUUID();
	const running = newer.run("hold-open", undefined, undefined, request);
	const finish = await until(async () => app.pending.get(newer.channel));
	if (outcome === "stopped") expect(await newer.stop()).toBe(true);
	else if (outcome === "failed")
		finish({ ok: false, error: new Error("failed") });
	else finish({ ok: true, text: "done" });
	app.pending.delete(newer.channel);
	const answered = outcome === "answered";
	expect((await running).ok).toBe(answered);
	const messages = (await app.book.history(id))?.messages;
	const input = messages?.find((m) => m.text === "hold-open");
	if (input?.role !== "user") throw new Error("missing dispatched input");
	expect(messages?.at(-1)?.role).toBe(answered ? "assistant" : "user");
	return { request, turnId: input.turnId, answered };
}

function checkTurns(previous: Mode, target: Mode, prior: boolean) {
	const label = `${previous} then ${target} ${prior ? "follow-up" : "first turn"}`;
	for (const action of ["cancel", "veto"] as const) {
		test(`${label}: ${action} after saving does not move the destination`, async () => {
			const fixture = await pair(previous, target);
			const { app, older, newer, deliver } = fixture;
			try {
				if (prior) expect((await newer.run("Opening")).ok).toBe(true);
				expect((await older.run("Latest dispatch")).ok).toBe(true);
				await refuse(fixture, action);
				expect(await deliver()).toBe(older.channel);
			} finally {
				await app.stop();
			}
		}, 15_000);
	}
	for (const outcome of ["failed", "stopped", "answered"] as const) {
		test(`${label}: ${outcome} dispatch supersedes earlier idle work`, async () => {
			const fixture = await pair(previous, target);
			const { app, task, older, newer, deliver, witness } = fixture;
			try {
				// Between campaigns, the latest outing still wins by admission order.
				// Across modes, put an idle reply between opening and follow-up.
				const campaigns = previous === "campaign" && target === "campaign";
				if (prior && !campaigns)
					expect((await newer.run("Opening")).ok).toBe(true);
				expect((await older.run("Earlier work")).ok).toBe(true);
				if (prior && campaigns)
					expect((await newer.run("Opening")).ok).toBe(true);
				const { request, turnId, answered } = await dispatch(fixture, outcome);
				const channel = await deliver();
				expect(channel).not.toBe(older.channel);
				if (answered) expect(channel).toBe(newer.channel);
				else expect(channel).not.toBe(newer.channel);
				expect((await app.book.get(task.id))?.sessions).toHaveLength(
					answered ? 2 : 3,
				);
				expect(app.turns).toHaveLength(prior ? 4 : 3);
				expect(await witness(request)).toEqual({
					dispatch_turn_id: turnId,
					progress_after: target === "legacy" ? task.version : null,
				});
			} finally {
				await app.stop();
			}
		}, 15_000);
	}
}

describeDb("latest task webhook destination", () => {
	for (const previous of modes)
		for (const target of modes)
			for (const prior of [false, true]) checkTurns(previous, target, prior);
});
