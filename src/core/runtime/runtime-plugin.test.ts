import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { INTERACTIVE_KINDS } from "pi-better-show";
import { Type } from "typebox";
import type {
	AgentRuntime,
	AgentSessions,
	HeldActionStore,
	RuntimeDeps,
} from "../contract/runtime.ts";
import { runMigrations } from "../db/migrations.ts";
import type { IdentityService } from "../identity/identity-service.ts";
import type { Principal } from "../identity/principal-store.ts";
import type { Speaker } from "../identity/speakers.ts";
import { HostStoppingError, PluginError } from "../kernel/errors.ts";
import { type Logger, silentLogger } from "../kernel/log.ts";
import type {
	LinkedSessions,
	PluginContext,
	RoundtablePlugin,
} from "../plugin-api/plugin.ts";
import { IDENTITY, RUNTIME } from "../plugin-api/services.ts";
import {
	collectContributions,
	linkSessions,
} from "../registry/contributions.ts";
import { resolveProviders } from "../registry/providers.ts";
import { ServiceRegistry } from "../registry/services.ts";
import { ChannelQueue } from "../routing/channel-queue.ts";
import { describeDb } from "../testing/database.ts";
import { scratchDatabase } from "../testing/fixture-database.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";
import { recordingLogger } from "../testing/recording-logger.ts";
import { PendingConfirmationStore } from "./pending-confirmation-store.ts";
import { PiAgentRuntime } from "./pi-agent-runtime.ts";
import {
	agentSessionsSlot,
	RUNTIME_PLUGIN,
	type RuntimePluginOptions,
	runtimePlugin,
	turnPolicy,
} from "./runtime-plugin.ts";
import { toolTiers } from "./tool-tiers.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function options(
	extra: Partial<RuntimePluginOptions> = {},
): RuntimePluginOptions {
	const dir = mkdtempSync(join(tmpdir(), "runtime-plugin-"));
	dirs.push(dir);
	return {
		owner: {
			id: "1",
			name: "Owner",
			pronouns: { subject: "they", object: "them", possessive: "their" },
		},
		// SAFETY: building the runtime reads nothing of the model runtime; a turn would.
		modelRuntime: {} as ModelRuntime,
		agentDir: join(dir, "agent"),
		dataDir: join(dir, "data"),
		model: { provider: "test", id: "model" },
		thinking: "low",
		judgeThreshold: 0.6,
		...extra,
	};
}

const loads: string[] = [];
const heldActions: HeldActionStore = {
	load: async (key) => void loads.push(key),
	save: async () => undefined,
};

/** The runtime plugin set up alone, over stand-in held actions, as far as setup reads them. */
async function setUp(
	plugin: RoundtablePlugin,
	filling: RoundtablePlugin[] = [],
	logger: Logger = silentLogger(),
	surfaces: Record<string, unknown> = { prompts: () => undefined },
	queue: unknown = {},
) {
	const plugins = [...filling, plugin];
	const services = new ServiceRegistry([...plugins]);
	let linked: LinkedSessions | undefined;
	const context = {
		logger,
		env: { locale: "en", timeZone: "UTC", now: () => new Date() },
		sessions: () => {
			if (!linked) throw new Error("not linked");
			return linked;
		},
		queue,
		toolTiers: toolTiers(),
		events: {},
		conversations: {},
		surfaces,
		turns: {},
		database: () => {
			throw new PluginError("no database");
		},
		providers: resolveProviders(plugins),
		dashboard: () => [],
	} as unknown as Omit<PluginContext, "services">;
	const registry = await collectContributions(
		plugins,
		context,
		toolTiers(),
		services,
	);
	linked = linkSessions(registry);
	return { services, registry };
}

const quiet: AgentRuntime = {
	runTurn: async () => ({ ok: true, text: "" }),
	steer: async () => false,
	stop: () => false,
	startFresh: async () => undefined,
	deleteConversation: async () => undefined,
	pendingConfirmation: () => undefined,
	heldActions: async () => undefined,
	recentTranscript: async () => [],
};

describe("the runtime plugin's turn policy", () => {
	test("hands the runtime the limits and autonomy it was given, and nothing it was not", () => {
		const autonomy = {
			yolo: { allow: ["shell.rm"], card: ["shell.push"] },
			longRunningMaxMs: 7_200_000,
		};
		expect(
			turnPolicy(
				options({
					turnTimeoutMs: 1_200_000,
					turnMaxMs: 3_600_000,
					turnTimeoutCardMs: 60_000,
					autonomy,
				}),
			),
		).toEqual({
			turnTimeoutMs: 1_200_000,
			turnMaxMs: 3_600_000,
			turnTimeoutCardMs: 60_000,
			autonomy,
		});
		expect(turnPolicy(options())).toEqual({});
	});
});

describeDb("runtime migration from channel holds", () => {
	test("upgrading leaves existing stale operations unmarked", async () => {
		const db = await scratchDatabase();
		try {
			const plugin = runtimePlugin(options());
			const id = "approval-task-edit-retirement-v1";
			await runMigrations(db.sql, [
				{
					name: plugin.name,
					migrations: plugin.migrations?.filter((m) => m.name !== id),
				},
			]);
			await db.sql`INSERT INTO approval_operations
				(ref,generation,control_id,source,source_version,scope_id,binding,expires_at,phase)
				VALUES (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'legacy',1,'old','{}',now(),'stale')`;
			expect((await runMigrations(db.sql, [plugin])).applied).toEqual([
				`runtime/${id}`,
			]);
			const [old] =
				await db.sql`SELECT phase, retired_by_task_edit FROM approval_operations`;
			expect(old).toEqual({ phase: "stale", retired_by_task_edit: false });
			expect((await runMigrations(db.sql, [plugin])).applied).toEqual([]);
		} finally {
			await db.drop();
		}
	});

	test("boot creates an empty operation ledger without inferring authority from old holds", async () => {
		const db = await scratchDatabase();
		try {
			await runMigrations(db.sql, [
				{
					name: RUNTIME_PLUGIN,
					migrations: PendingConfirmationStore.migrations(),
				},
			]);
			const legacy = await PendingConfirmationStore.attach(db.sql);
			const held = {
				selectionId: "tools",
				heldAt: new Date(),
				calls: [{ tool: "send", input: "{}", action: "send" }],
			};
			await legacy.save("room:a", held);
			const plugin = runtimePlugin(options());
			const upgrade = await runMigrations(db.sql, [plugin]);
			expect(await legacy.load("room:a")).toEqual(held);
			expect(upgrade.applied).toEqual([
				"runtime/approval-operations-v1",
				"runtime/approval-personal-stages-v1",
				"runtime/approval-task-edit-retirement-v1",
			]);
			expect(await db.sql`SELECT * FROM approval_personal_stages`).toHaveLength(
				0,
			);
			expect(await db.sql`SELECT * FROM approval_operations`).toHaveLength(0);
			expect((await runMigrations(db.sql, [plugin])).applied).toEqual([]);
		} finally {
			await db.drop();
		}
	});
});

describe("the runtime plugin", () => {
	test("is named runtime, migrates the held actions, and provides the runtime", () => {
		const plugin = runtimePlugin(options());
		expect(plugin.name).toBe(RUNTIME_PLUGIN);
		expect(RUNTIME_PLUGIN).toBe("runtime");
		expect(plugin.migrations?.map((m) => m.name)).toEqual([
			"held-actions",
			"held-actions-speaker",
			"held-actions-speaker-hold",
			"held-actions-principal",
			"approval-operations-v1",
			"approval-personal-stages-v1",
			"approval-task-edit-retirement-v1",
		]);
		expect(plugin.provides?.map((key) => key.id)).toEqual([
			"roundtable.runtime",
		]);
	});

	test("builds the Pi runtime when no plugin fills the runtime slot", async () => {
		const { services } = await setUp(
			runtimePlugin(options(), async () => heldActions),
		);
		expect(services.get(RUNTIME)).toBeInstanceOf(PiAgentRuntime);
	});

	test("builds the filling plugin's runtime once, from deps that know no agents without the agent server", async () => {
		let built = 0;
		let deps: RuntimeDeps | undefined;
		const echo: RoundtablePlugin = {
			name: "echo",
			providers: {
				runtime: (given) => {
					built += 1;
					deps = given;
					return quiet;
				},
			},
			setup: () => ({}),
		};
		const { services } = await setUp(
			runtimePlugin(options(), async () => heldActions),
			[echo],
		);
		expect(services.get(RUNTIME)).toBe(quiet);
		expect(built).toBe(1);
		const given = deps;
		if (!given) throw new Error("the factory was not called");
		expect(given.owner).toEqual({ id: "1", name: "Owner" });
		expect(given.env.timeZone).toBe("UTC");
		expect(given.agents).toBeUndefined();
		expect(typeof given.sessions).toBe("function");
		expect(typeof given.prompts).toBe("function");
		expect(typeof given.judge.askYesNo).toBe("function");
		expect(given.toolTiers).toBeDefined();
		expect(await given.confirmations.load("web:1")).toBeUndefined();
		expect(loads).toContain("web:1");
	});

	test("the deps give the formatting guidance of the surface that serves a channel", async () => {
		let deps: RuntimeDeps | undefined;
		const echo: RoundtablePlugin = {
			name: "echo",
			providers: {
				runtime: (given) => {
					deps = given;
					return quiet;
				},
			},
			setup: () => ({}),
		};
		await setUp(
			runtimePlugin(options(), async () => heldActions),
			[echo],
			silentLogger(),
			{
				prompts: () => undefined,
				of: (channel: string) =>
					channel.startsWith("chat:")
						? {
								surface: "chat",
								formatting: "No tables.",
								blocks: INTERACTIVE_KINDS,
								support: (key: string) =>
									key === "chat:quiet" ? { formatting: "Quiet." } : undefined,
							}
						: channel.startsWith("bare:")
							? { surface: "bare" }
							: undefined,
			},
		);
		expect(deps?.formatting?.("chat:1")).toBe("No tables.");
		expect(deps?.formatting?.("chat:quiet")).toBe("Quiet.");
		// A surface that draws no interactive kind is told so, even with no guidance of its own.
		expect(deps?.formatting?.("bare:1")).toStartWith(
			"Display blocks that ask for input (a form, option buttons or a checklist written as a fenced block in a reply) are not drawn in this chat:",
		);
		expect(deps?.formatting?.("other:1")).toBeUndefined();
	});

	test("the deps read the agent server's sessions once it binds them", async () => {
		let deps: RuntimeDeps | undefined;
		const echo: RoundtablePlugin = {
			name: "echo",
			providers: {
				runtime: (given) => {
					deps = given;
					return quiet;
				},
			},
			setup: () => ({}),
		};
		const slot = agentSessionsSlot();
		await setUp(
			runtimePlugin(options({ agents: slot }), async () => heldActions),
			[echo],
		);
		expect(deps?.agents).toBeUndefined();
		const sessions: AgentSessions = {
			workDir: "/work",
			skills: () => [],
			modelOf: () => ({ model: "test/model", thinking: "off" }),
			turnChannel: (scope) => scope.home,
		};
		slot.bind(sessions);
		expect(deps?.agents).toBe(sessions);
		expect(() => slot.bind(sessions)).toThrow("bound once");
	});

	test("its preflight leaves the runtime's preflight to the host, and its runtime service disposes it", async () => {
		const calls: string[] = [];
		const runtime: AgentRuntime = {
			...quiet,
			preflight: async () => void calls.push("preflight"),
			dispose: () => void calls.push("dispose"),
		};
		const echo: RoundtablePlugin = {
			name: "echo",
			providers: { runtime: () => runtime },
			setup: () => ({}),
		};
		const plugin = runtimePlugin(options(), async () => heldActions);
		const { registry } = await setUp(plugin, [echo]);
		await plugin.preflight?.();
		const service = registry.services.find((s) => s.name === "runtime");
		await service?.stop?.();
		expect(calls).toEqual(["dispose"]);
	});

	test("a runtime without preflight or dispose is left alone by them", async () => {
		const runtime = { stop: () => false } as unknown as AgentRuntime;
		const echo: RoundtablePlugin = {
			name: "echo",
			providers: { runtime: () => runtime },
			setup: () => ({}),
		};
		const plugin = runtimePlugin(options(), async () => heldActions);
		const { registry } = await setUp(plugin, [echo]);
		await plugin.preflight?.();
		const service = registry.services.find((s) => s.name === "runtime");
		await service?.stop?.();
	});
});

describe("the runtime plugin's preflight of claude-bridge with memory", () => {
	const person = (id: string) => ({ id }) as Principal;
	/** The identity service of a host whose stored roles are these: each principal's tier, and the owners. */
	function identity(tiers: Record<string, "owner" | "admin" | "member">) {
		const service = {
			list: async () => Object.keys(tiers).map(person),
			tierOf: async (id: string) => tiers[id],
			owners: async () =>
				Object.entries(tiers)
					.filter(([, tier]) => tier === "owner")
					.map(([id]) => person(id)),
		} as unknown as IdentityService;
		return {
			name: "identity",
			provides: [IDENTITY],
			setup: ({ services }) => {
				services.provide(IDENTITY, service);
				return {};
			},
		} satisfies RoundtablePlugin;
	}
	const echo: RoundtablePlugin = {
		name: "echo",
		providers: { runtime: () => quiet },
		setup: () => ({}),
	};
	const bridge = { provider: "claude-bridge", id: "claude-opus-5-5" };

	test("warns without stopping boot when stored roles admit someone besides the owner", async () => {
		for (const tiers of [
			{ "1": "owner", p_bo: "owner" },
			{ "1": "owner", p_bo: "member" },
		] as const) {
			const plugin = runtimePlugin(
				options({ model: bridge, memory: true }),
				async () => heldActions,
			);
			const recorder = recordingLogger();
			await setUp(plugin, [identity(tiers), echo], recorder.logger);
			await plugin.preflight?.();
			expect(
				recorder.lines
					.filter((line) => line.level === "warn")
					.map((line) => line.message)
					.join(" "),
			).toMatch(/claude-bridge.*private memory.*risk/s);
		}
	});

	test("admitted guests and newly granted roles do not refuse turns without private history", async () => {
		const dir = mkdtempSync(join(tmpdir(), "runtime-plugin-bridge-"));
		dirs.push(dir);
		// A faux model under claude-bridge's provider id, so the guard sees the host run on it.
		const core = createFauxCore({
			provider: "claude-bridge",
			models: [{ id: "faux-1" }],
		});
		let asked = 0;
		core.setResponses(
			Array.from({ length: 4 }, () => () => {
				asked += 1;
				return fauxAssistantMessage("OK.");
			}),
		);
		const modelRuntime = await ModelRuntime.create({
			authPath: join(dir, "auth.json"),
			modelsPath: null,
			allowModelNetwork: false,
			refreshOnCreate: false,
		});
		modelRuntime.registerProvider("claude-bridge", {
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
		const tiers: Record<string, "owner" | "admin" | "member"> = {
			"1": "owner",
		};
		const plugin = runtimePlugin(
			options({
				model: { provider: "claude-bridge", id: "faux-1" },
				memory: true,
				modelRuntime,
				thinking: "off",
			}),
			async () => heldActions,
		);
		// The compaction tool every session requires, as pi-self-compact registers it.
		const compact: RoundtablePlugin = {
			name: "compact",
			setup: () => ({
				sessionTools: [
					{
						name: "compact",
						phase: "tools",
						snapshot: () => ({
							revision: 0,
							factory: () => (pi) =>
								pi.registerTool({
									name: "compact_session",
									label: "compact_session",
									description: "Compact the session.",
									parameters: Type.Object({}),
									execute: async () => {
										throw new Error("not scripted");
									},
								}),
						}),
					},
				],
			}),
		};
		const { services } = await setUp(plugin, [identity(tiers), compact]);
		await plugin.preflight?.();
		const runtime = services.get(RUNTIME);
		const turn = (speaker: Speaker) =>
			runtime.runTurn({
				channel: "fake:room",
				kind: "owner",
				text: "Hello.",
				speaker,
				selection: { id: "chat", tools: [], groups: [] },
			});
		const owner: Speaker = {
			id: "1",
			name: "Owner",
			tier: "owner",
			principalId: "1",
		};
		const bo: Speaker = {
			id: "bo-1",
			name: "Bo",
			tier: "member",
			principalId: "p_bo",
		};
		try {
			expect((await turn(owner)).ok).toBe(true);
			expect(asked).toBe(1);
			// `roundtable principal grant` gives Bo a lasting role while the host runs.
			tiers.p_bo = "member";
			expect((await turn(bo)).ok).toBe(true);
			expect(asked).toBe(2);
			expect((await turn(owner)).ok).toBe(true);
			expect(asked).toBe(3);
		} finally {
			runtime.dispose?.();
		}
	});

	test("boots for the owner alone, without memory, or on another provider", async () => {
		const crowd = { "1": "owner", p_bo: "member" } as const;
		for (const [tiers, extra] of [
			[{ "1": "owner" }, { model: bridge, memory: true }],
			[crowd, { model: bridge, memory: false }],
			[crowd, { memory: true }],
		] as const) {
			const plugin = runtimePlugin(options(extra), async () => heldActions);
			await setUp(plugin, [identity(tiers), echo]);
			await plugin.preflight?.();
		}
	});
});

describe("the runtime plugin's drain wiring", () => {
	test("a task a report turn starts is refused while the host drains, though the report itself runs", async () => {
		const dir = mkdtempSync(join(tmpdir(), "runtime-plugin-drain-"));
		dirs.push(dir);
		const core = createFauxCore({
			provider: "faux",
			models: [{ id: "faux-1" }],
		});
		core.appendResponses([
			fauxAssistantMessage([fauxToolCall("probe_task", {})], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxText("Done.")]),
		]);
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
		const refused: string[] = [];
		const tools: RoundtablePlugin = {
			name: "probe",
			setup: () => ({
				personas: [{ kind: "owner", prompt: () => "You are the persona." }],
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
										await session
											.runTask({
												selection: { tools: [], groups: [] },
												text: "a task",
												timeoutMs: 10_000,
												exclude: [],
											})
											.catch((error: unknown) => {
												refused.push(
													error instanceof Error
														? error.message
														: String(error),
												);
											});
										return {
											content: [{ type: "text", text: "tried" }],
											details: undefined,
										};
									},
								}),
						}),
					},
					{
						name: "compactor",
						phase: "tools",
						snapshot: () => ({
							revision: 0,
							factory: () => (pi) =>
								pi.registerTool({
									name: "compact_session",
									label: "compact_session",
									description: "Compact the session.",
									parameters: Type.Object({}),
									execute: async () => {
										throw new Error("not scripted");
									},
								}),
						}),
					},
				],
			}),
		};
		const queue = new ChannelQueue();
		const plugin = runtimePlugin(
			options({
				model: { provider: "faux", id: "faux-1" },
				modelRuntime,
				thinking: "off",
			}),
			async () => heldActions,
		);
		const { services } = await setUp(
			plugin,
			[tools],
			silentLogger(),
			{ prompts: () => undefined },
			queue,
		);
		const runtime = services.get(RUNTIME);
		try {
			queue.close();
			const result = await queue.finishing(() =>
				queue.run("probe:room", () =>
					runtime.runTurn({
						channel: "probe:room",
						kind: "owner",
						text: "report",
						speaker: OWNER_SPEAKER,
						selection: { id: "probe", tools: ["probe_task"], groups: [] },
					}),
				),
			);
			expect(result).toMatchObject({ ok: true, text: "Done." });
			expect(refused).toEqual([new HostStoppingError().message]);
		} finally {
			runtime.dispose?.();
		}
	});
});
