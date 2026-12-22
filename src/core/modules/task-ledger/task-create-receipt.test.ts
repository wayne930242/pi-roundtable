import { afterEach, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { memoryProjection } from "../../runtime/extensions/private-memory.ts";
import { describeDb } from "../../testing/database.ts";
import { draftHost } from "../../testing/fixtures/draft-host.ts";
import { registeredTools, toolNamed } from "../../testing/run-tool.ts";
import { entryCreator } from "./session-access.ts";
import { ledgerTools } from "./session-tools.ts";

const input = { title: "Private request", description: "Private notes" };
const name = "task_create";
type Host = Awaited<ReturnType<typeof draftHost>>;
const hosts: Host[] = [];

const scribe = {
	name: "scribe",
	displayName: "Editor",
	prompt: "Edit.",
	fixedEntry: true,
};

async function room(agent: "scribe" | "guide", committed: () => void) {
	const h = await draftHost(crypto.randomUUID(), {
		extraAgents: agent === "scribe" ? [scribe] : [],
	});
	hosts.push(h);
	const home = agentRoomKey("app", agent);
	const context = h.host.sessionContext({ name: agent, home, session: home });
	context.speaker = () => h.speaker;
	context.byMessage = () => true;
	// Both real writers resolve only after SQL.begin commits. Interrupt before
	// the registered tool can publish the receipt, without timing the database.
	async function afterCommit<T>(write: Promise<T>) {
		const result = await write;
		committed();
		return result;
	}
	const createAtEntry = entryCreator(h.sql, h);
	const { sessionTools } = ledgerTools(
		{
			...h.ledger,
			forTurn(turn) {
				const book = h.ledger.forTurn(turn);
				return {
					...book,
					create: (...args) => afterCommit(book.create(...args)),
				};
			},
		},
		h.server,
		undefined,
		undefined,
		undefined,
		undefined,
		(...args) => afterCommit(createAtEntry(...args)),
	);
	const entry = sessionTools.find((t) => t.name === `tool:${name}`);
	const tools = await registeredTools(entry?.snapshot().factory(context));
	const bo = () => ({ ...h.speaker, id: "bo", principalId: "bo" });
	return { h, context, tool: toolNamed(tools, name), bo };
}

describeDb("task_create receipts", () => {
	afterEach(async () => {
		for (const h of hosts.splice(0)) await h.stop();
	});

	test("the create guard sees the returned task ID inside the inserting transaction", async () => {
		const h = await draftHost(crypto.randomUUID());
		hosts.push(h);
		let seen: string | undefined;
		const created = await h.book.create(input, async (tx, id?: string) => {
			seen = id;
			if (id)
				expect(await tx`SELECT id FROM ledger_tasks WHERE id=${id}`).toEqual([
					{ id },
				]);
			return true;
		});
		expect(seen).toBe(created.id);
	});

	for (const agent of ["scribe", "guide"] as const) {
		for (const interruption of ["abort", "switch", "closed session"]) {
			test(`${agent}: ${interruption} after commit hides the brief without inviting a retry`, async () => {
				const stop = new AbortController();
				const { h, context, tool, bo } = await room(agent, () => {
					if (interruption === "abort") stop.abort();
					else if (interruption === "switch") context.speaker = bo;
					else
						context.speaker = () => {
							throw new Error("No active turn");
						};
				});
				const call = fauxToolCall(name, input);
				const result = await tool.execute(call.id, input, stop.signal);
				const tasks = await h.book.list();
				expect(tasks).toHaveLength(1);
				expect(tasks[0]).toMatchObject({
					...input,
					assignee: null,
					sessions: [],
				});
				const details = { privateTo: h.speaker.principalId };
				const receipt = {
					content: [{ type: "text", text: "Task created. Do not retry." }],
					details,
				};
				expect(result).toEqual(receipt);
				const history: ContextWithSystemEvent["messages"] = [
					fauxAssistantMessage(call, { stopReason: "toolUse" }),
					{
						role: "toolResult",
						toolCallId: call.id,
						toolName: name,
						timestamp: 2,
						isError: !!result.isError,
						content: [{ type: "text", text: result.content[0]?.text ?? "" }],
						details,
					},
				];
				const other = memoryProjection(history, { shared: true, reader: "bo" });
				const shown = JSON.stringify(other ?? history);
				for (const value of [input.title, input.description, details.privateTo])
					expect(shown).not.toContain(value);
			});
		}

		test(`${agent}: an abort or speaker switch before commit still refuses and rolls back`, async () => {
			let commits = 0;
			const { h, context, tool, bo } = await room(agent, () => commits++);
			const stop = new AbortController();
			const pending = tool.execute("abort", input, stop.signal);
			stop.abort();
			const aborted = await pending;
			const switched = tool.execute("switch", input);
			context.speaker = bo;
			for (const result of [aborted, await switched]) {
				expect(result.isError).toBe(true);
				expect(result.content[0]?.text).toContain("not available");
			}
			expect(commits).toBe(0);
			expect(await h.book.list()).toEqual([]);
		});
	}
});
