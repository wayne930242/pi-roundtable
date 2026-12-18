import { expect, test } from "bun:test";
import type { TurnRequest } from "pi-roundtable";
import { describeDb, partial } from "pi-roundtable/testing";
import type { TaskTurnView } from "../api-types.ts";
import { rest } from "../testing/e-host.ts";
import { bootHandoff } from "../testing/work-handoff-host.ts";

const instruction =
	"Explain the existing evidence only; do not rerun the work.";

// Drive the registered before_agent_start handler, reusing it on the next turn
// just as a warm session does. The turn request alone cannot prove prompt delivery.
async function promptReader(
	app: Awaited<ReturnType<typeof bootHandoff>>,
	turn: TurnRequest,
) {
	if (!turn.agent) throw new Error("missing task agent");
	const session = app.host.sessionContext(turn.agent);
	const tool = app.host.context
		.sessions()
		.plan.tools.find((item) => item.name === "agent-prompt");
	const factory = tool?.snapshot().factory(session);
	if (!factory) throw new Error("missing agent prompt");
	let read: (() => Promise<string>) | undefined;
	await factory(
		partial<Parameters<typeof factory>[0]>({
			on(event, handler) {
				if (event !== "before_agent_start") return () => {};
				read = async () => {
					const systemPromptOptions = { appendSystemPrompt: "" };
					await Reflect.apply(handler, undefined, [
						{ systemPromptOptions },
						{},
					]);
					return systemPromptOptions.appendSystemPrompt;
				};
				return () => {
					read = undefined;
				};
			},
		}),
	);
	if (!read) throw new Error("missing prompt handler");
	return read;
}

describeDb("campaign follow-up attribution", () => {
	test("only this turn's system prompt receives the explanation rule; owner history and runtime input keep the question verbatim", async () => {
		const app = await bootHandoff({ campaigns: true });
		try {
			const task = await app.book.change(
				await app.book.create({ title: "Numbers", assignee: "scout" }),
				{ kind: "newSession" },
			);
			const id = task.sessions[0]?.conversationId;
			if (!id) throw new Error("missing conversation");
			const closing = { result: "Seven", evidence: "Appendix", unfinished: [] };
			app.controls.during = async ({ agent, channel, speaker }) => {
				await app.ledger
					.forTurn({ agent, channel, speaker })
					.closeCampaign?.(closing);
			};
			const handle = await app.team.taskConversation?.(
				app.speaker,
				app.book,
				id,
			);
			expect((await handle?.run("check"))?.ok).toBe(true);
			const root = `tasks/${task.id}`;
			const campaign = `${root}/campaign-history/${id}`;
			const session = `${root}/sessions/${id}`;
			const request = (path: string, body?: unknown) =>
				rest(app, path, {
					who: "owner",
					headers: { "x-task-principal": encodeURIComponent(app.owner) },
					...(body !== undefined && {
						method: "POST",
						body: JSON.stringify(body),
					}),
				});
			const input = (text: string) => ({
				version: task.version,
				assignmentVersion: task.assignmentVersion,
				text,
				requestId: crypto.randomUUID(),
			});
			const question = input("  Which table?\n\n\u7b2c\u5e7e\u9801\uff1f  ");
			const prompts: string[] = [];
			let cached: Awaited<ReturnType<typeof promptReader>> | undefined;
			app.controls.during = async (turn) => {
				if (turn.channel === handle?.channel) {
					cached ??= await promptReader(app, turn);
					prompts.push(await cached());
				} else {
					const read = await promptReader(app, turn);
					prompts.push(await read());
				}
			};
			expect(
				(
					await request(`${campaign}/followup`, {
						...question,
						prompt: "override",
					})
				).status,
			).toBe(400);
			expect((await request(`${campaign}/followup`, question)).status).toBe(
				200,
			);
			expect((await request(`${campaign}/followup`, question)).status).toBe(
				409,
			);
			const users = (await app.book.history(id))?.messages
				.filter((m) => m.role === "user")
				.map((m) => m.text);
			expect(users).toEqual(["check", question.text]);
			expect(await (await request(`${session}/history`)).json()).toMatchObject({
				messages: [
					{ role: "user" },
					{ role: "assistant" },
					{ role: "user", text: question.text },
					{ role: "assistant" },
				],
			});
			expect(app.turns[1]).toMatchObject({
				text: question.text,
				byMessage: true,
			});
			expect(prompts[0]).toContain(instruction);
			expect((await request(`${session}/send`, input("ordinary"))).status).toBe(
				409,
			);
			expect(app.turns).toHaveLength(2);
			expect(await cached?.()).not.toContain(instruction);
			const again = await request(`${campaign}/again`, input("new outing"));
			expect(again.status).toBe(200);
			const { session: fresh, version } = (await again.json()) as TaskTurnView;
			expect(fresh.conversationId).not.toBe(id);
			expect(
				(
					await request(`${root}/sessions/${fresh.conversationId}/send`, {
						...input("ordinary"),
						version,
					})
				).status,
			).toBe(200);
			expect(prompts).toHaveLength(3);
			for (const prompt of prompts.slice(1))
				expect(prompt).not.toContain(instruction);
			expect(app.turns.slice(2).map((turn) => turn.text)).toEqual([
				"new outing",
				"ordinary",
			]);
			expect(await app.book.closing?.(task.id, id)).toMatchObject(closing);
		} finally {
			await app.stop();
		}
	}, 30000);
});
