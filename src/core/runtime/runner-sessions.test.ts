import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AgentRuntime, HeldActionStore } from "../contract/runtime.ts";
import { ConfigError } from "../domain/errors.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { ApprovalOptions, Prompts } from "../interactions/prompts.ts";
import { silentLogger } from "../kernel/log.ts";
import type {
	AgentTools,
	LinkedSessions,
	PluginContext,
	RoundtablePlugin,
} from "../plugin-api/plugin.ts";
import { RUNTIME } from "../plugin-api/services.ts";
import {
	collectContributions,
	linkSessions,
} from "../registry/contributions.ts";
import { resolveProviders } from "../registry/providers.ts";
import { ServiceRegistry } from "../registry/services.ts";
import { ChannelQueue } from "../routing/channel-queue.ts";
import { runnerShellRule } from "../runner/runner-holds.ts";
import { RUNNER } from "../runner/runner-port.ts";
import { type RunnerSettings, runnerSettings } from "../runner/settings.ts";
import { withReplyFiles } from "../shared/reply-files.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import { runtimePlugin } from "./runtime-plugin.ts";
import type { PiAgentRuntimeOptions } from "./runtime-types.ts";
import { SessionFactory } from "./session-factory.ts";
import { toolTiers } from "./tool-tiers.ts";

const dirs: string[] = [];
const runtimes: AgentRuntime[] = [];
afterEach(() => {
	for (const runtime of runtimes.splice(0)) runtime.dispose?.();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const SETTINGS = runnerSettings({ driver: "socket", socket: "/s/runner.sock" });
const WS = "/roundtable-runner/ws/web_c1";
const MEMBER: Speaker = {
	id: "p_bo",
	name: "Bo",
	tier: "member",
	principalId: "p_bo",
};
const held: HeldActionStore = {
	load: async () => undefined,
	save: async () => undefined,
};

/** The tools the model was offered, as the request's system messages added and removed them. */
function offered(context: TranscriptContext): string[] {
	const tools = new Set<string>();
	for (const message of context.messages) {
		if (message.role !== "system") continue;
		for (const tool of message.toolsAdded ?? []) tools.add(tool.name);
		for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
	}
	return [...tools].sort();
}

/** A guest persona, a tool that runs a task beside the turn, and the fake runner as `RUNNER`. */
function plugins(runner: FakeRunner | undefined): RoundtablePlugin[] {
	const guest: RoundtablePlugin = {
		name: "guest",
		setup: () => ({
			personas: [{ kind: "guest", prompt: () => "You help guests." }],
			sessionTools: [
				{
					name: "probe",
					phase: "tools",
					snapshot: () => ({
						revision: 0,
						factory: (session) => (pi) =>
							pi.registerTool({
								name: "probe_task",
								label: "probe_task",
								description: "Run a task beside this conversation.",
								parameters: Type.Object({}),
								execute: async () => {
									const report = await session.runTask({
										selection: { tools: ["bash"], groups: [] },
										text: "list the files",
										timeoutMs: 10_000,
										exclude: [],
									});
									return {
										content: [{ type: "text", text: report }],
										details: undefined,
									};
								},
							}),
					}),
				},
			],
			toolTiers: { probe_task: "member" },
		}),
	};
	if (!runner) return [guest];
	return [
		{
			name: "fake-runner",
			provides: [RUNNER],
			setup: ({ services }) => {
				services.provide(RUNNER, runner);
				return { holdRules: [runnerShellRule] };
			},
		},
		guest,
	];
}

/** The Pi runtime of a host with the runner, or without, answering with the scripted steps. */
async function host(options: {
	agentTools: AgentTools;
	runner?: FakeRunner;
	steps: FauxResponseStep[];
	prompts?: Prompts;
}) {
	const dir = mkdtempSync(join(tmpdir(), "runner-sessions-"));
	dirs.push(dir);
	const core = createFauxCore({ provider: "faux", models: [{ id: "faux-1" }] });
	core.setResponses(options.steps);
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	modelRuntime.registerProvider("faux", {
		api: core.api,
		apiKey: "test",
		baseUrl: "http://faux.invalid",
		streamSimple: core.streamSimple,
		models: [
			{
				id: "faux-1",
				name: "Faux",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100_000,
				maxTokens: 1_000,
			},
		],
	});
	const plugin = runtimePlugin(
		{
			owner: {
				id: "1",
				name: "Owner",
				pronouns: { subject: "they", object: "them", possessive: "their" },
			},
			modelRuntime,
			agentDir: join(dir, "agent"),
			dataDir: join(dir, "data"),
			model: { provider: "faux", id: "faux-1" },
			thinking: "off",
			judgeThreshold: 0.6,
		},
		async () => held,
	);
	const all = [...plugins(options.runner), plugin];
	const services = new ServiceRegistry(all);
	let linked: LinkedSessions | undefined;
	// The host lowers attach_file, as a host whose members send files does.
	const tiers = toolTiers({ attach_file: "member" });
	const env: Partial<PluginContext["env"]> = {
		locale: "en",
		timeZone: "UTC",
		now: () => new Date(),
		agentTools: options.agentTools,
		...(options.runner ? { runner: SETTINGS } : {}),
	};
	const context = {
		logger: silentLogger(),
		env,
		sessions: () => {
			if (!linked) throw new Error("not linked");
			return linked;
		},
		queue: new ChannelQueue(),
		toolTiers: tiers,
		events: {},
		conversations: {},
		surfaces: { prompts: () => options.prompts, of: () => undefined },
		turns: {},
		database: () => {
			throw new Error("no database");
		},
		providers: resolveProviders(all),
		dashboard: () => [],
	} as unknown as Omit<PluginContext, "services">;
	const registry = await collectContributions(all, context, tiers, services);
	linked = linkSessions(registry);
	const runtime = services.get(RUNTIME);
	runtimes.push(runtime);
	return runtime;
}

const turn = (tools: string[]) => ({
	channel: "web:c1" as const,
	kind: "guest",
	text: "hello",
	speaker: MEMBER,
	selection: { id: "guest", tools, groups: [] },
});

describe("a host with a runner", () => {
	test("on a chat-only host, a persona naming bash runs it in the runner, and a member speaker is offered the four tools", async () => {
		const runner = new FakeRunner();
		runner.files.set(`${WS}/out.txt`, Buffer.from("result"));
		let seen: string[] = [];
		const runtime = await host({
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
		const runtime = await host({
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
		const runtime = await host({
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
		const runtime = await host({ agentTools: "full", runner, steps: [] });
		await runtime.deleteConversation("web:c1");
		expect(runner.calls).toEqual([
			{ op: "remove-workspace", conversation: "web_c1" },
		]);
		expect(runner.files.size).toBe(0);
	});

	test("without a runner a chat-only host still refuses a persona that names bash", async () => {
		const runtime = await host({
			agentTools: "chat-only",
			steps: [fauxAssistantMessage([fauxText("Done.")])],
		});
		await expect(runtime.runTurn(turn(["bash"]))).rejects.toThrow(
			"a tool selection names bash",
		);
	});

	test("without a runner a full host offers a member no shell, as before", async () => {
		let seen: string[] = [];
		const runtime = await host({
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

/** A factory over the options `runnerFor` and `toolsFor` read. */
function factory(agentTools: AgentTools, runner?: RunnerSettings) {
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
	} as unknown as PiAgentRuntimeOptions;
	return new SessionFactory(options, {
		speaker: () => undefined,
		origin: () => undefined,
		client: () => undefined,
		formatting: () => undefined,
		withholdsMemory: () => false,
		runTask: async () => "",
	});
}

describe("which sessions the runner serves", () => {
	const owner = { agent: false, kind: "owner" };
	const guest = { agent: false, kind: "guest" };
	const agent = { agent: true, kind: "owner" };

	test("none without a runner, on either kind of host", () => {
		for (const tools of ["full", "chat-only"] as const)
			for (const session of [owner, guest, agent])
				expect(factory(tools).runnerFor(session, "web:c1")).toBeUndefined();
	});

	test("every session but the owner's own on a full host, agents' included", () => {
		const sessions = factory("full", SETTINGS);
		expect(sessions.runnerFor(owner, "web:c1")).toBeUndefined();
		expect(sessions.runnerFor(guest, "web:c1")?.workspace).toBe(WS);
		expect(sessions.runnerFor(agent, "discord:42")?.conversation).toBe(
			"discord_42",
		);
	});

	test("on a chat-only host, personas but not agents, whose selection naming bash stays refused", () => {
		const sessions = factory("chat-only", SETTINGS);
		expect(sessions.runnerFor(guest, "web:c1")).toBeDefined();
		expect(sessions.runnerFor(agent, "discord:42")).toBeUndefined();
		expect(() => sessions.toolsFor({ tools: ["bash"], groups: [] })).toThrow(
			ConfigError,
		);
		expect(sessions.toolsFor({ tools: ["bash"], groups: [] }, true)).toContain(
			"bash",
		);
	});
});
