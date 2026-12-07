import { afterEach, describe, expect, test } from "bun:test";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ConfigError } from "../domain/errors.ts";
import type { ApprovalOptions, Prompts } from "../interactions/prompts.ts";
import type { AgentTools, LinkedSessions } from "../plugin-api/plugin.ts";
import type { RunnerSettings } from "../runner/settings.ts";
import { withReplyFiles } from "../shared/reply-files.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	MEMBER,
	offered,
	runnerHost,
	SETTINGS,
	turn,
	WS,
} from "../testing/fixtures/runner-host.ts";
import type { PiAgentRuntimeOptions } from "./runtime-types.ts";
import { SessionFactory } from "./session-factory.ts";

afterEach(disposeRunnerHosts);

describe("a host with a runner", () => {
	test("on a chat-only host, a persona naming bash runs it in the runner, and a member speaker is offered the four tools", async () => {
		const runner = new FakeRunner();
		runner.files.set(`${WS}/out.txt`, Buffer.from("result"));
		let seen: string[] = [];
		const runtime = await runnerHost({
			agentTools: "chat-only",
			runner,
			steps: [
				(context) => {
					seen = offered(context);
					return fauxAssistantMessage(
						[fauxToolCall("bash", { command: "echo hi" })],
						{ stopReason: "toolUse" },
					);
				},
				fauxAssistantMessage(
					[fauxToolCall("attach_file", { path: "out.txt" })],
					{
						stopReason: "toolUse",
					},
				),
				fauxAssistantMessage([fauxText("Done.")]),
			],
		});
		// The surface's turn collects the files the turn attached, as a host's turns do.
		const result = await withReplyFiles(true, () =>
			runtime.runTurn(turn(["bash", "read", "edit", "write", "attach_file"])),
		);
		expect(result).toMatchObject({ ok: true, text: "Done." });
		expect(seen).toEqual(
			expect.arrayContaining(["attach_file", "bash", "edit", "read", "write"]),
		);
		expect(runner.calls).toContainEqual({
			op: "exec",
			conversation: "web_c1",
			command: "echo hi",
			cwd: WS,
			timeoutMs: SETTINGS.commandTimeoutMs,
		});
		expect(runner.calls.map((c) => c.op)).toEqual(["exec", "stat", "read"]);
		expect(result.ok && result.files?.map((file) => file.name)).toEqual([
			"out.txt",
		]);
	});

	test("a member's destructive command waits on a card that is theirs alone, at the runner's tier, then runs in the runner", async () => {
		const runner = new FakeRunner();
		const cards: { tier: unknown; options: ApprovalOptions | undefined }[] = [];
		const prompts: Prompts = {
			confirm: async (_title, _message, _signal, tier, _wait, _d, options) => {
				cards.push({ tier, options });
				options?.approvedBy?.({
					principalId: MEMBER.principalId,
					speakerId: MEMBER.id,
					name: MEMBER.name,
				});
				return "approved";
			},
			ask: async () => undefined,
		};
		const runtime = await runnerHost({
			agentTools: "chat-only",
			runner,
			prompts,
			steps: [
				fauxAssistantMessage(
					[fauxToolCall("bash", { command: "rm -rf /data" })],
					{
						stopReason: "toolUse",
					},
				),
				fauxAssistantMessage([fauxText("Done.")]),
			],
		});
		const result = await runtime.runTurn({
			...turn(["bash"]),
			interactive: true,
		});
		expect(result).toMatchObject({ ok: true, text: "Done." });
		expect(cards).toHaveLength(1);
		expect(cards[0]?.tier).toBe("member");
		expect(cards[0]?.options?.speakerOnly).toBe(true);
		expect(runner.calls.map((c) => c.command)).toEqual(["rm -rf /data"]);
	});

	test("a task beside a turn the runner serves runs its bash in the same workspace", async () => {
		const runner = new FakeRunner();
		const runtime = await runnerHost({
			agentTools: "full",
			runner,
			steps: [
				fauxAssistantMessage([fauxToolCall("probe_task", {})], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall("bash", { command: "ls" })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxText("one file")]),
				fauxAssistantMessage([fauxText("Done.")]),
			],
		});
		const result = await runtime.runTurn(turn(["probe_task"]));
		expect(result).toMatchObject({ ok: true, text: "Done." });
		expect(runner.calls).toEqual([
			{
				op: "exec",
				conversation: "web_c1",
				command: "ls",
				cwd: WS,
				timeoutMs: SETTINGS.commandTimeoutMs,
			},
		]);
	});

	test("deleting a conversation removes its workspace in the runner", async () => {
		const runner = new FakeRunner();
		runner.files.set(`${WS}/a.txt`, Buffer.from("a"));
		const runtime = await runnerHost({ agentTools: "full", runner, steps: [] });
		await runtime.deleteConversation("web:c1");
		expect(runner.calls).toEqual([
			{ op: "remove-workspace", conversation: "web_c1" },
		]);
		expect(runner.files.size).toBe(0);
	});

	test("a selection naming Pi's grep, find, ls or powershell is refused where the runner serves the session", async () => {
		for (const agentTools of ["chat-only", "full"] as const)
			for (const name of ["grep", "find", "ls", "powershell"]) {
				const runtime = await runnerHost({
					agentTools,
					runner: new FakeRunner(),
					steps: [fauxAssistantMessage([fauxText("Done.")])],
				});
				const refused = await runtime
					.runTurn(turn(["bash", name]))
					.catch((error: unknown) => error);
				expect(refused).toBeInstanceOf(ConfigError);
				expect((refused as Error).message).toContain(
					`a tool selection names ${name}`,
				);
				expect((refused as Error).message).toContain("runner");
			}
	});

	test("without a runner a chat-only host still refuses a persona that names bash", async () => {
		const runtime = await runnerHost({
			agentTools: "chat-only",
			steps: [fauxAssistantMessage([fauxText("Done.")])],
		});
		await expect(runtime.runTurn(turn(["bash"]))).rejects.toThrow(
			"a tool selection names bash",
		);
	});

	test("without a runner a full host offers a member no shell, as before", async () => {
		let seen: string[] = [];
		const runtime = await runnerHost({
			agentTools: "full",
			steps: [
				(context) => {
					seen = offered(context);
					return fauxAssistantMessage([fauxText("Done.")]);
				},
			],
		});
		const result = await runtime.runTurn(turn(["bash", "read", "attach_file"]));
		expect(result).toMatchObject({ ok: true, text: "Done." });
		expect(seen).toEqual(["ask_user"]);
	});
});

/** A factory over the options `runnerFor` and `toolsFor` read; `ownersOnly` names the agent conversations only the owners reach. */
function factory(
	agentTools: AgentTools,
	runner?: RunnerSettings,
	ownersOnly?: (scope: { session: string }) => boolean,
) {
	// SAFETY: runnerFor and toolsFor read only these options and the linked plan.
	const options = {
		agentTools,
		...(runner
			? { runner: { settings: runner, port: () => new FakeRunner() } }
			: {}),
		sessions: () =>
			({
				piPackages: [],
				plan: { tools: [], mcp: [] },
			}) as unknown as LinkedSessions,
		...(ownersOnly ? { agents: { ownersOnly } } : {}),
	} as unknown as PiAgentRuntimeOptions;
	return new SessionFactory(options, {
		speaker: () => undefined,
		origin: () => undefined,
		client: () => undefined,
		formatting: () => undefined,
		channelAttachment: () => () => undefined,
		withholdsMemory: () => false,
		runTask: async () => "",
	});
}

describe("which sessions the runner serves", () => {
	const agent = {
		name: "scout",
		session: "discord:42",
		home: "discord:42",
	} as const;

	test("none without a runner, on either kind of host", () => {
		for (const tools of ["full", "chat-only"] as const)
			for (const [scope, kind] of [
				[undefined, "owner"],
				[undefined, "guest"],
				[agent, "owner"],
			] as const)
				expect(factory(tools).runnerFor(scope, kind, "web:c1")).toBeUndefined();
	});

	test("every session but the owner's own on a full host, agents' included", () => {
		const sessions = factory("full", SETTINGS);
		expect(sessions.runnerFor(undefined, "owner", "web:c1")).toBeUndefined();
		expect(sessions.runnerFor(undefined, "guest", "web:c1")?.workspace).toBe(
			WS,
		);
		expect(sessions.runnerFor(agent, "owner", "discord:42")?.conversation).toBe(
			"discord_42",
		);
	});

	test("not an agent's conversation only the owners reach, which keeps the host's shell", () => {
		const room = {
			name: "scout",
			session: "app:agent.scout",
			home: "app:agent.scout",
		} as const;
		const sessions = factory(
			"full",
			SETTINGS,
			(scope) => scope.session === room.session,
		);
		expect(sessions.runnerFor(room, "owner", room.home)).toBeUndefined();
		expect(sessions.runnerFor(agent, "owner", agent.home)).toBeDefined();
		// A persona's conversation is not an agent's, whatever its key.
		expect(sessions.runnerFor(undefined, "guest", room.home)).toBeDefined();
	});

	test("on a chat-only host, personas but not agents, whose selection naming bash stays refused", () => {
		const sessions = factory("chat-only", SETTINGS);
		expect(sessions.runnerFor(undefined, "guest", "web:c1")).toBeDefined();
		expect(sessions.runnerFor(agent, "owner", "discord:42")).toBeUndefined();
		expect(() => sessions.toolsFor({ tools: ["bash"], groups: [] })).toThrow(
			ConfigError,
		);
		expect(sessions.toolsFor({ tools: ["bash"], groups: [] }, true)).toContain(
			"bash",
		);
	});
});
