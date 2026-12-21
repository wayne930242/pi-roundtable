import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	type FauxResponseStep,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type {
	AgentRuntime,
	AgentSessions,
	HeldActionStore,
} from "../../contract/runtime.ts";
import type { SessionTool } from "../../domain/sessions.ts";
import type { Speaker } from "../../identity/speakers.ts";
import type { Prompts } from "../../interactions/prompts.ts";
import { silentLogger } from "../../kernel/log.ts";
import type { Autonomy } from "../../modes/autonomy.ts";
import type { ConversationModes } from "../../modes/conversation-modes.ts";
import type {
	AgentTools,
	LinkedSessions,
	PluginContext,
	RoundtablePlugin,
} from "../../plugin-api/plugin.ts";
import { MODES, RUNTIME } from "../../plugin-api/services.ts";
import {
	collectContributions,
	linkSessions,
} from "../../registry/contributions.ts";
import { resolveProviders } from "../../registry/providers.ts";
import { ServiceRegistry } from "../../registry/services.ts";
import { ChannelQueue } from "../../routing/channel-queue.ts";
import { runnerShellRule } from "../../runner/runner-holds.ts";
import { RUNNER } from "../../runner/runner-port.ts";
import { runnerSettings } from "../../runner/settings.ts";
import {
	agentSessionsSlot,
	runtimePlugin,
} from "../../runtime/runtime-plugin.ts";
import { toolTiers } from "../../runtime/tool-tiers.ts";
import type { FakeRunner } from "../fake-runner.ts";

// A Pi runtime over the fake runner, for the tests of sessions the runner serves.

const dirs: string[] = [];
const runtimes: AgentRuntime[] = [];

/** Ends the runtimes `runnerHost` made and removes their directories; call it after each test. */
export function disposeRunnerHosts(): void {
	for (const runtime of runtimes.splice(0)) runtime.dispose?.();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
}

export const SETTINGS = runnerSettings({
	driver: "socket",
	socket: "/s/runner.sock",
});
export const WS = "/roundtable-runner/ws/web_c1";
export const MEMBER: Speaker = {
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
export function offered(context: TranscriptContext): string[] {
	const tools = new Set<string>();
	for (const message of context.messages) {
		if (message.role !== "system") continue;
		for (const tool of message.toolsAdded ?? []) tools.add(tool.name);
		for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
	}
	return [...tools].sort();
}

/** A guest persona, a tool that runs a task beside the turn, and the fake runner as `RUNNER`. */
function plugins(
	runner: FakeRunner | undefined,
	modes: RunnerHostOptions["modes"],
	sessionTools: readonly SessionTool[] = [],
): RoundtablePlugin[] {
	const guest: RoundtablePlugin = {
		name: "guest",
		setup: () => ({
			personas: [{ kind: "guest", prompt: () => "You help guests." }],
			sessionTools: [
				...sessionTools,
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
	const all: RoundtablePlugin[] = [guest];
	if (modes)
		all.push({
			name: "fake-modes",
			provides: [MODES],
			setup: ({ services }) => {
				// SAFETY: the runtime reads only peek and autoApproved of the modes.
				services.provide(MODES, modes as ConversationModes);
				return { events: {} };
			},
		});
	if (runner)
		all.unshift({
			name: "fake-runner",
			provides: [RUNNER],
			setup: ({ services }) => {
				services.provide(RUNNER, runner);
				return { holdRules: [runnerShellRule] };
			},
		});
	return all;
}

/** What a test host is made of; see `runnerHost`. */
export interface RunnerHostOptions {
	agentTools: AgentTools;
	autonomy?: Autonomy;
	runner?: FakeRunner;
	steps: FauxResponseStep[];
	prompts?: Prompts;
	confirmations?: HeldActionStore;
	/** The conversations' modes, as the `MODES` service gives them; without, none is on. */
	modes?: Pick<ConversationModes, "peek" | "autoApproved">;
	/** The agent server's settings for agent turns; a stand-in gives what is left out. */
	agents?: Partial<AgentSessions>;
	sessionTools?: readonly SessionTool[];
}

/**
 * The Pi runtime of a host with the runner, or without, answering with the scripted steps.
 * `disposeRunnerHosts` ends the runtimes and removes their directories.
 */
export async function runnerHost(options: RunnerHostOptions) {
	const dir = mkdtempSync(join(tmpdir(), "runner-sessions-"));
	dirs.push(dir);
	const agents = agentSessionsSlot();
	agents.bind({
		workDir: join(dir, "work"),
		skills: () => [],
		modelOf: () => ({ model: "faux/faux-1", thinking: "off" }),
		turnChannel: (scope) => scope.session,
		...options.agents,
	});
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
			...(options.autonomy ? { autonomy: options.autonomy } : {}),
			agents,
		},
		async () => options.confirmations ?? held,
	);
	const all = [
		...plugins(options.runner, options.modes, options.sessionTools),
		plugin,
	];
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

/** A member's turn in the guest conversation `web:c1`, with the tools it selects. */
export const turn = (tools: string[]) => ({
	channel: "web:c1" as const,
	kind: "guest",
	text: "hello",
	speaker: MEMBER,
	selection: { id: "guest", tools, groups: [] },
});
