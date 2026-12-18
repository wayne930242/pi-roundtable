import { afterAll, beforeAll, expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import { PgAgentStore } from "../../agents/agent-store.ts";
import { AgentServerTeam } from "../../agents/agent-team.ts";
import { FakeRuntime } from "../../agents/agent-team-fake-runtime.ts";
import { agentRoomKey } from "../../agents/team-keys.ts";
import { TASK_LEDGER, taskLedger } from "../../builtin/task-ledger.ts";
import { NO_ATTACHMENTS } from "../../domain/attachment.ts";
import type { ChannelKey } from "../../domain/sessions.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import { AGENTS, IDENTITY } from "../../plugin-api/services.ts";
import {
	memoryProjection,
	summaryProjection,
} from "../../runtime/extensions/private-memory.ts";
import { requiredTools, toolsFor } from "../../runtime/session-tool-names.ts";
import { describeDb } from "../../testing/database.ts";
import {
	callRegisteredTool,
	type RegisteredTool,
	registeredTools,
	toolNamed,
} from "../../testing/run-tool.ts";
import { testHost } from "../../testing/test-host.ts";

const managerNames = [
	"task_archive",
	"task_assign",
	"task_complete",
	"task_create",
	"task_edit",
	"task_get",
	"task_progress",
	"task_reopen",
	"task_search",
];
const workerNames = ["task_current", "task_defer", "task_report"];
const room = (name: string) => agentRoomKey("desk", name);
const home = (name: string) => ({
	name,
	session: room(name),
	home: room(name),
});
const taskTool = (name: string) => name.startsWith("task_");

class Runtime extends FakeRuntime {
	async steer() {
		return false;
	}
	pendingConfirmation() {
		return undefined;
	}
}

async function boot() {
	const runtime = new Runtime();
	const names = ["guide", "scout"];
	const host = await testHost({
		discord: false,
		runtime,
		config: {
			team: { id: crypto.randomUUID() },
			coordinator: "guide",
			agents: names.map((name) => ({
				name,
				displayName: name,
				prompt: "Help.",
			})),
			access: {
				owners: [
					{ name: "Ada", principal: "ada" },
					{ name: "Bo", principal: "bo" },
				],
			},
		},
		plugins: [
			taskLedger(),
			{
				name: "desk",
				setup: () => ({
					surfaces: [
						{
							surface: "desk",
							agentRooms: true,
							agentRoomsOwnersOnly: true,
							start: async () => undefined,
							sendReply: async () => undefined,
						},
					],
				}),
			},
		],
	});
	try {
		const { services, logger } = host.context;
		const { team, directory } = services.get(AGENTS);
		if (!(team instanceof AgentServerTeam))
			throw new Error("expected agent team");
		const deadline = Date.now() + 3000;
		while (
			names.some((name) => !directory.agent(name)) &&
			Date.now() < deadline
		)
			await Bun.sleep(10);
		expect(team.coordinator()).toBe("guide");
		const identity = services.get(IDENTITY);
		const ada = await identity.speakerFor("ada");
		const bo = await identity.speakerFor("bo");
		const ledger = services.get(TASK_LEDGER);
		const book = ledger.forOwner(ada);
		const { plan } = host.context.sessions();
		const direct = (speaker = ada, name = "guide") =>
			team.answerOwner(room(name), speaker, "hi", "hi", NO_ATTACHMENTS);
		const last = () => {
			const turn = runtime.turns.at(-1);
			if (!turn) throw new Error("expected an agent turn");
			return turn;
		};
		const selected = () =>
			toolsFor(last().selection, { plan, chatOnly: false }, logger, true)
				.filter(taskTool)
				.sort();
		async function session(scope = last().agent) {
			const context = host.sessionContext(scope);
			context.speaker = () => last().speaker;
			context.byMessage = () => last().byMessage === true;
			context.provenance = () => last().provenance;
			const tools: RegisteredTool[] = [];
			for (const tool of plan.tools) {
				if (tool.name.startsWith("tool:task_"))
					tools.push(
						...(await registeredTools(tool.snapshot().factory(context))),
					);
			}
			const call = async (name: string, input: Record<string, unknown> = {}) =>
				(await callRegisteredTool(toolNamed(tools, name), input, false)).text;
			return { context, names: tools.map((t) => t.name).sort(), tools, call };
		}
		return {
			host,
			runtime,
			team,
			ada,
			bo,
			book,
			other: ledger.forOwner(bo),
			direct,
			selected,
			session,
			last,
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

describeDb("opt-in ledger tools on agent turns", () => {
	let h: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		h = await boot();
	});
	afterAll(async () => {
		await h?.host.stop();
	});

	test("direct coordinator tools keep versions, search past work and never open a session", async () => {
		await h.direct();
		expect(h.selected()).toEqual(managerNames);
		const { names, call } = await h.session();
		expect(names).toEqual(managerNames);
		const before = h.runtime.turns.length;
		const draft = JSON.parse(
			await call("task_create", { assignee: "scout", owner: "bo" }),
		);
		expect(draft).toMatchObject({
			title: "",
			description: "",
			assignee: null,
			version: 1,
		});
		const id: string = draft.id;
		const change = async (name: string, version: number, input = {}) =>
			JSON.parse(await call(name, { id, version, ...input }));
		await change("task_edit", 1, {
			title: "Build",
			description: "Check totals",
		});
		await change("task_assign", 2, {
			agent: "scout",
			handoff: "Use June",
			kind: "newSession",
		});
		await change("task_progress", 3, { text: "First estimate" });
		await change("task_progress", 4, { text: "Final estimate" });
		expect(await call("task_complete", { id, version: 4 })).toContain(
			"version",
		);
		expect(await change("task_complete", 5)).toMatchObject({
			status: "completed",
		});
		expect(await change("task_archive", 6)).toMatchObject({
			status: "archived",
		});
		expect(
			JSON.parse(await call("task_search", { query: "first estimate" })),
		).toMatchObject({ tasks: [{ id, version: 7 }], more: false });
		expect(
			JSON.parse(
				await call("task_search", { query: "first estimate", status: "open" }),
			),
		).toEqual({ tasks: [], more: false });
		expect(JSON.parse(await call("task_get", { id }))).toMatchObject({
			id,
			title: "Build",
			description: "Check totals",
			assignee: "scout",
			handoff: "Use June",
			progress: "Final estimate",
			sessions: [],
		});
		expect(await change("task_reopen", 7)).toMatchObject({ status: "open" });
		await change("task_assign", 8, { agent: null });
		expect(await h.book.get(id)).toMatchObject({
			version: 9,
			assignee: null,
			sessions: [],
		});
		expect(await h.other.get(id)).toBeUndefined();
		expect(h.runtime.turns.length).toBe(before);
	});

	test("only the speaker sees ledger arguments and results, including refusals, in a shared room", async () => {
		const task = await h.book.create({
			title: "ARG_SECRET",
			description: "RESULT_SECRET",
		});
		await h.direct();
		const { tools } = await h.session();
		for (const [name, args, failed] of [
			["task_search", { query: task.title }, false],
			[
				"task_edit",
				{ title: task.title, description: "", id: task.id, version: 27 },
				true,
			],
		] as const) {
			const part = fauxToolCall(name, args);
			const result = await toolNamed(tools, name).execute(part.id, args);
			expect(!!result.isError).toBe(failed);
			const details = "details" in result ? result.details : undefined;
			const history: ContextWithSystemEvent["messages"] = [
				fauxAssistantMessage(part, { stopReason: "toolUse" }),
				{
					role: "toolResult",
					toolCallId: part.id,
					toolName: name,
					timestamp: 2,
					isError: failed,
					content: [{ type: "text", text: result.content[0]?.text ?? "" }],
					// SAFETY: this is the actual JSON returned to Pi by the registered tool.
					details: details as never,
				},
			];
			const visible = (reader: string) =>
				JSON.stringify(
					memoryProjection(history, { shared: true, reader }) ?? history,
				);
			expect(visible(h.ada.principalId)).toContain(task.title);
			if (!failed)
				expect(visible(h.ada.principalId)).toContain(task.description);
			for (const shown of [
				visible(h.bo.principalId),
				JSON.stringify(summaryProjection(history)),
			]) {
				expect(shown).not.toContain(task.title);
				expect(shown).not.toContain(task.description);
			}
			expect(details).toEqual({ privateTo: h.ada.principalId });
		}
	});

	test("an interrupted or invalid ledger call does not publish its unowned arguments", () => {
		for (const name of [...managerNames, ...workerNames]) {
			const part = fauxToolCall(name, { query: "ARG_SECRET" });
			const history: ContextWithSystemEvent["messages"] = [
				fauxAssistantMessage(part, { stopReason: "toolUse" }),
			];
			for (const interrupted of [true, false]) {
				if (!interrupted)
					history.push({
						role: "toolResult",
						toolCallId: part.id,
						toolName: name,
						timestamp: 2,
						isError: true,
						content: [{ type: "text", text: "validation: ARG_SECRET" }],
						details: {},
					});
				const other = memoryProjection(history, {
					shared: true,
					reader: h.bo.principalId,
				});
				expect(JSON.stringify(other ?? history)).not.toContain("ARG_SECRET");
				expect(JSON.stringify(summaryProjection(history))).not.toContain(
					"ARG_SECRET",
				);
			}
		}
	});

	test("a reused main session refuses indirect turns, forged principals and another owner's task", async () => {
		const task = await h.book.create({ title: "private to Ada" });
		await h.direct();
		const { call, context } = await h.session();
		const forged = {
			id: task.id,
			version: task.version,
			principalId: "ada",
			speaker: h.ada,
			byMessage: true,
		};
		const denied = async () => {
			expect(h.selected()).toEqual([]);
			expect(await call("task_get", forged)).not.toContain(task.title);
			await call("task_archive", forged);
			expect(await h.book.get(task.id)).toEqual(task);
		};
		for (const provenance of [undefined, "handoff"] as const) {
			await h.team.answerBackground(
				room("guide"),
				h.ada,
				"report",
				!!provenance,
				undefined,
				provenance,
			);
			await denied();
		}
		context.byMessage = () => true;
		expect(await call("task_get", forged)).not.toContain(task.title);
		for (const speaker of [
			{ ...h.ada, tier: "member" as const },
			{ ...h.ada, principalId: SYSTEM_PRINCIPAL },
		]) {
			await h.direct(speaker);
			await denied();
		}
		await h.direct({ ...h.ada, principalId: "missing" });
		expect(await call("task_get", forged)).not.toContain(task.title);
		await h.direct(h.bo);
		expect(await call("task_get", forged)).not.toContain(task.title);
		expect(
			JSON.parse(
				await call("task_search", { query: task.title, owner: "ada" }),
			),
		).toEqual({ tasks: [], more: false });
		await h.direct();
		expect(await call("task_get", forged)).toContain(task.title);
	});

	test("worker scope wins over coordinator name, forged input, sibling sessions and expired grants", async () => {
		const other = await h.book.create({
			title: "Other task",
			assignee: "guide",
		});
		const first = await h.book.create({ title: "Totals", assignee: "scout" });
		const old = await h.book.change(first, {
			kind: "progress",
			text: "hidden old progress",
		});
		await h.direct();
		const main = await h.session();
		await main.call("task_assign", {
			id: old.id,
			version: old.version,
			agent: "guide",
			handoff: "Only this summary",
		});
		const assigned = await h.book.get(old.id);
		if (!assigned) throw new Error("missing assignment");
		expect(assigned.sessions).toEqual([]);
		const a = await h.book.change(assigned, { kind: "newSession" });
		const b = await h.book.change(a, { kind: "newSession" });
		const link = a.sessions[0];
		if (!link) throw new Error("missing session");
		const task = await h.team.taskConversation(
			h.ada,
			h.book,
			link.conversationId,
		);
		await task.handoff("Summary");
		expect(h.selected()).toEqual(workerNames);
		const { names, call, context } = await h.session();
		expect(names).toEqual(workerNames);
		const spoof = {
			id: other.id,
			taskId: other.id,
			agent: "guide",
			kind: "archive",
			owner: "bo",
		};
		const read = () => call("task_current", spoof);
		const scope = h.last().agent;
		if (!scope) throw new Error("missing task scope");
		const wrongAgent = await h.session({ ...scope, name: "scout" });
		expect(await wrongAgent.call("task_current", spoof)).not.toContain(
			first.title,
		);
		context.speaker = () => h.bo;
		expect(await read()).not.toContain(first.title);
		context.speaker = () => h.ada;
		const seen = JSON.parse(await read());
		expect(seen).toMatchObject({
			id: a.id,
			version: b.version,
			handoff: "Only this summary",
			progress: "",
		});
		await task.run("Report now");
		expect(h.selected()).toEqual(workerNames);
		context.byMessage = () => false;
		expect(await read()).not.toContain(first.title);
		context.byMessage = () => true;
		expect(
			await call("task_report", { version: a.version, text: "late" }),
		).toContain("version");
		const report = JSON.parse(
			await call("task_report", {
				...spoof,
				version: b.version,
				text: "Current note",
			}),
		);
		expect(report).toMatchObject({
			id: a.id,
			status: "open",
			progress: "Current note",
			version: b.version + 1,
		});
		for (const result of [seen, report]) {
			expect(result).not.toHaveProperty("history");
			expect(result).not.toHaveProperty("sessions");
			expect(JSON.stringify(result)).not.toContain(old.progress);
		}
		expect(await h.book.get(other.id)).toEqual(other);
		const reassigned = await h.book.change(report, {
			kind: "assign",
			agent: "scout",
		});
		const back = await h.book.change(reassigned, {
			kind: "assign",
			agent: "guide",
		});
		expect(await read()).not.toContain(first.title);
		await call("task_report", { version: back.version, text: "stale" });
		expect(await h.book.get(a.id)).toEqual(back);
	});

	test("startup requires no conditional tools; ordinary places, group seats and false homes register none", async () => {
		const { plan, requiredTools: required } = h.host.context.sessions();
		expect(
			requiredTools(required, plan, h.host.context.logger).filter(taskTool),
		).toEqual([]);
		await h.direct(h.ada, "scout");
		expect(h.selected()).toEqual([]);
		const { directory } = h.host.context.services.get(AGENTS);
		if (!(directory instanceof PgAgentStore))
			throw new Error("expected host store");
		await directory.createAgent({
			name: "helper",
			displayName: "Helper",
			prompt: "Assist.",
			parent: "guide",
		});
		const conversationId = crypto.randomUUID();
		const channel: ChannelKey = `agenttask:${conversationId}`;
		const taskScope = {
			home: channel,
			session: channel,
			task: { conversationId, taskId: crypto.randomUUID() },
		};
		for (const scope of [
			undefined,
			home("scout"),
			home("helper"),
			{ ...taskScope, name: "helper" },
			{ ...taskScope, name: "guide", group: "crew" },
			{ ...home("guide"), group: "crew" },
			{ ...home("scout"), name: "guide" },
			{ ...home("guide"), session: room("scout") },
		]) {
			const offered = await h.host.sessionTools(scope);
			expect(offered.flatMap((entry) => entry.tools).filter(taskTool)).toEqual(
				[],
			);
		}
	});
});
