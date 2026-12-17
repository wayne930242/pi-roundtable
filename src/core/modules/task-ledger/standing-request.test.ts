import { afterEach, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxToolCall,
	type JsonObject,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	memoryProjection,
	summaryProjection,
} from "../../runtime/extensions/private-memory.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import {
	disposeRunnerHosts,
	offered,
	runnerHost,
} from "../../testing/fixtures/runner-host.ts";
import type { TaskSummary } from "./ledger.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];
async function boot(team = crypto.randomUUID(), options = { campaigns: true }) {
	const h = await draftHost(team, options);
	hosts.push(h);
	return h;
}
async function shutdown() {
	disposeRunnerHosts();
	for (const h of hosts.splice(0)) await h.stop();
}

const proposal = {
	reason: "PRIVATE_recurring checks %_A",
	suggestedSchedule: "PRIVATE_every Tuesday",
	futureWork: "PRIVATE_check sources and flag gaps",
};
const propose = { action: "proposeStanding", ...proposal };

async function prepare(h: Host, existing?: TaskSummary) {
	const task = await h.book.change(
		existing ??
			(await h.book.create({ assignee: "scout", title: "PRIVATE_brief" })),
		{ kind: "newSession" },
	);
	const id = task.sessions.at(-1)?.conversationId;
	if (!id) throw new Error("missing session");
	return { task, id };
}

async function pi(h: Host, id: string, calls: JsonObject[]) {
	const requests: TranscriptContext[] = [];
	const runtime = await runnerHost({
		agentTools: "full",
		sessionTools: h.host.context
			.sessions()
			.plan.tools.filter((tool) => tool.name === "tool:rt"),
		steps: [
			...calls.map((args) => (context: TranscriptContext) => {
				requests.push(context);
				return fauxAssistantMessage(fauxToolCall("rt", args), {
					stopReason: "toolUse",
				});
			}),
			(context) => {
				requests.push(context);
				return fauxAssistantMessage("done");
			},
		],
	});
	h.runtime.runTurn = (request) => runtime.runTurn(request);
	expect(await (await h.open(id)).run("PRIVATE_message")).toMatchObject({
		ok: true,
		text: "done",
	});
	const first = requests[0];
	const last = requests.at(-1);
	if (!first || !last) throw new Error("missing Pi request");
	expect(offered(first)).toContain("rt");
	const history = last.messages.filter(
		(entry) => entry.role === "assistant" || entry.role === "toolResult",
	);
	const shared = memoryProjection(history, { shared: true, reader: "other" });
	for (const projection of [shared ?? history, summaryProjection(history)])
		expect(JSON.stringify(projection)).not.toContain("PRIVATE_");
	return history.filter((message) => message.role === "toolResult");
}

describeDb("standing requests are not conversions", () => {
	afterEach(shutdown);

	test("real Pi rt accepts a private proposal for this campaign only, not a promotion or a new assignment", async () => {
		const h = await boot();
		const { task, id } = await prepare(h);
		const other = await prepare(h);
		await (await h.open(id)).run("start");
		const todo = await h.book.createTodo?.({
			conversationId: id,
			title: "PRIVATE_pending",
			assignee: "guide",
		});
		if (!todo) throw new Error("missing todo");
		const schedules = await h.sql`SELECT id FROM schedules ORDER BY id`;
		const results = await pi(h, id, [
			propose,
			propose,
			{ ...propose, conversationId: other.id },
			{ ...propose, taskId: other.task.id },
			{ ...propose, reason: " " },
			{ action: "proposeStanding", reason: "incomplete" },
			{ action: "approveStanding" },
		]);
		expect(results.map((r) => r.isError)).toEqual([
			false,
			false,
			true,
			true,
			true,
			true,
			true,
		]);
		const receipts = results.slice(0, 2).map((r) => {
			expect(r.details).toEqual({ privateTo: h.speaker.principalId });
			const part = r.content[0];
			if (part?.type !== "text") throw new Error("missing receipt");
			return JSON.parse(part.text);
		});
		expect(receipts[0]).toEqual({
			id: expect.any(String),
			taskId: task.id,
			conversationId: id,
		});
		expect(receipts[1]).toEqual(receipts[0]);
		expect(await h.book.get(task.id)).toEqual(task);
		expect(await h.book.get(other.task.id)).toEqual(other.task);
		expect(await h.book.list()).toHaveLength(2);
		expect(
			await h.book.listTodosPage?.({ conversationId: id, limit: 1 }),
		).toEqual({
			todos: [todo],
			more: false,
		});
		expect(await h.sql`SELECT id FROM schedules ORDER BY id`).toEqual(
			schedules,
		);
	}, 20_000);
});
