import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ChannelAttachmentRequest } from "../contract/channel-attachment.ts";
import type {
	AgentRuntime,
	AgentSessions,
	HeldActionStore,
	RuntimeDeps,
} from "../contract/runtime.ts";
import { supportOf } from "../domain/block-support.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { InterimTextMode } from "../domain/interim.ts";
import {
	type EffortPolicy,
	formatModelRef,
	type ModelRef,
	type ThinkingLevel,
} from "../domain/models.ts";
import type { IdentityService } from "../identity/identity-service.ts";
import type { OwnerIdentity } from "../identity/owner-identity.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { PromptScope } from "../interactions/prompts.ts";
import { AGENT_BRIEF, EffortJudge } from "../judging/effort-judge.ts";
import type { Autonomy } from "../modes/autonomy.ts";
import type { PluginContext, RoundtablePlugin } from "../plugin-api/plugin.ts";
import {
	CONVERSATIONS,
	IDENTITY,
	MODES,
	RUNTIME,
} from "../plugin-api/services.ts";
import { RUNNER } from "../runner/runner-port.ts";
import {
	approvalOperationsMigration,
	approvalStagesMigration,
	approvalTaskEditRetirementMigration,
} from "./approval-migration.ts";
import {
	BRIDGE_MEMORY_FIX,
	bridgeMemoryProblem,
	liveBridgeRefusal,
	onClaudeBridge,
} from "./bridge-guard.ts";
import { PendingConfirmationStore } from "./pending-confirmation-store.ts";
import { PiAgentRuntime } from "./pi-agent-runtime.ts";
import type { PiAgentRuntimeOptions } from "./runtime-types.ts";
import { soleOwner } from "./sole-owner.ts";

const NO_MODES = { yolo: false, longRunning: false } as const;

/** The name of the runtime plugin, as `serviceStarted` events and the migration ledger name it. */
export const RUNTIME_PLUGIN = "runtime";

/**
 * Where the agent server hands the runtime its per-agent settings. The runtime is built before the
 * agent server sets up, so it reads them at each turn; on a host without the agent server they stay
 * unbound and no agent turn can run.
 */
export interface AgentSessionsSlot {
	/** The agent server's settings, or undefined while none are bound. */
	current(): AgentSessions | undefined;
	/** Called once, by the agent server's setup. */
	bind(sessions: AgentSessions): void;
}

export function agentSessionsSlot(): AgentSessionsSlot {
	let bound: AgentSessions | undefined;
	return {
		current: () => bound,
		bind: (sessions) => {
			if (bound)
				throw new Error(
					"the agent sessions are bound once, by the agent server",
				);
			bound = sessions;
		},
	};
}

export interface RuntimePluginOptions {
	imageTool?: NonNullable<PiAgentRuntimeOptions["imageTool"]>;
	/** Who the conversations serve, as prompts and tool results name them. */
	owner: OwnerIdentity & { id: string };
	/** Shared with the rest of the host, so logins refresh in one place. */
	modelRuntime: ModelRuntime;
	agentDir: string;
	dataDir: string;
	/** The assistant's model, and the thinking level the effort judge falls back to. */
	model: ModelRef;
	thinking: ThinkingLevel;
	/** How sure the effort judge must be before its answer is used. */
	judgeThreshold: number;
	/** Picks a rule per turn instead of the judge's default; see `EffortPolicy`. */
	effortPolicy?: EffortPolicy;
	/** The agent server's settings, bound when it sets up; without a slot no agent turn runs. */
	agents?: AgentSessionsSlot;
	/** Whether turns post the text they write before their final answer as they go; default "on". */
	interimText?: InterimTextMode;
	/** An intermediate text this long or longer is posted as an ordinary message; default 400. */
	interimPrimaryChars?: number;
	/** Whether the host keeps each person's memory; bridge turns then check private history. */
	memory?: boolean;
	/** Why the configuration lets several people speak in a shared conversation, as `configuredCrowd` says. */
	crowd?: string;
	/** A turn's budget, in ms; see `PiAgentRuntimeOptions.turnTimeoutMs`. */
	turnTimeoutMs?: number;
	/** The most one turn works in all, in ms; see `PiAgentRuntimeOptions.turnMaxMs`. */
	turnMaxMs?: number;
	/** How long the card at a turn's limit waits, in ms; see `PiAgentRuntimeOptions.turnTimeoutCardMs`. */
	turnTimeoutCardMs?: number;
	/** How far yolo and long-running reach; the modes themselves are the `MODES` service's. */
	autonomy?: Autonomy;
}

/** The turn limits and autonomy the plugin's options set, as the runtime's options name them. */
export function turnPolicy(
	options: RuntimePluginOptions,
): Pick<
	PiAgentRuntimeOptions,
	"turnTimeoutMs" | "turnMaxMs" | "turnTimeoutCardMs" | "autonomy"
> {
	return {
		...(options.turnTimeoutMs === undefined
			? {}
			: { turnTimeoutMs: options.turnTimeoutMs }),
		...(options.turnMaxMs === undefined
			? {}
			: { turnMaxMs: options.turnMaxMs }),
		...(options.turnTimeoutCardMs === undefined
			? {}
			: { turnTimeoutCardMs: options.turnTimeoutCardMs }),
		...(options.autonomy ? { autonomy: options.autonomy } : {}),
	};
}

/**
 * The runtime every conversation turn runs on, built once at setup and provided as `RUNTIME`: the
 * `runtime` provider slot's when a plugin fills it, Pi's otherwise. It keeps the held actions'
 * table, so a host without the agent server still holds and restores actions across a restart.
 */
export function runtimePlugin(
	options: RuntimePluginOptions,
	/** Opens the held actions' store; a test hands a stand-in, so the plugin sets up without a database. */
	openHeldActions: (
		context: Pick<PluginContext, "database">,
	) => Promise<HeldActionStore> = (context) =>
		PendingConfirmationStore.attach(context.database()),
): RoundtablePlugin {
	let identity: IdentityService | undefined;
	let warn: ((message: string) => void) | undefined;
	// Admission is a startup risk warning, not proof that this conversation holds private history.
	const bridgeRefusal = liveBridgeRefusal({
		memory: options.memory,
		crowd: options.crowd,
		identity: () => identity,
		primary: options.owner.id,
	});
	return {
		name: RUNTIME_PLUGIN,
		migrations: [
			...PendingConfirmationStore.migrations(),
			approvalOperationsMigration,
			approvalStagesMigration,
			approvalTaskEditRetirementMigration,
		],
		provides: [RUNTIME],
		preflight: async () => {
			if (onClaudeBridge(options.model)) {
				const why = await bridgeRefusal();
				if (why)
					warn?.(
						`${bridgeMemoryProblem(formatModelRef(options.model), why)} ${BRIDGE_MEMORY_FIX}`,
					);
			}
		},
		setup: async (context) => {
			const { logger, providers, services } = context;
			identity = services.find(IDENTITY);
			// A configured runner that no plugin provides stops the boot, naming the runner plugin.
			const runner = context.env.runner && {
				settings: context.env.runner,
				port: services.lazy(RUNNER),
			};
			warn = (message) => logger.warn({}, message);
			const heldActions = await openHeldActions(context);
			const prompts = (channel: ChannelKey, scope?: PromptScope | Speaker) =>
				context.surfaces.prompts(channel, scope);
			const agents = () => options.agents?.current();
			const formatting = (channel: ChannelKey) =>
				supportOf(context.surfaces.of(channel), channel).formatting;
			const channelAttachment = (
				channel: ChannelKey,
				request: ChannelAttachmentRequest,
			) =>
				context.surfaces.of(channel)?.readChannelAttachment?.(channel, request);
			const running: AgentRuntime = providers.filled.has("runtime")
				? providers.runtime(
						runtimeDeps({
							logger,
							env: context.env,
							owner: { id: options.owner.id, name: options.owner.name },
							sessions: context.sessions,
							toolTiers: context.toolTiers,
							prompts,
							formatting,
							channelAttachment,
							agents,
							confirmations: heldActions,
							judge: providers.judge,
						}),
					)
				: new PiAgentRuntime({
						managed: {
							database: () => context.database(),
							queue: context.queue,
						},
						owner: options.owner,
						// Read at every turn that names no conversation, after every plugin set up.
						conversationOf: async (key) => {
							const record = await services.find(CONVERSATIONS)?.get(key);
							if (!record) return undefined;
							return record.visibility === "private" &&
								record.principalId !== undefined
								? { visibility: "private", principalId: record.principalId }
								: { visibility: "shared" };
						},
						principalOf: async (id) => services.find(IDENTITY)?.principal(id),
						soleOwner: () => soleOwner(services.find(IDENTITY), logger),
						memory: options.memory === true,
						// Read at every turn, after every plugin set up; a host without the modes has none on.
						modes: {
							peek: (channel) =>
								services.find(MODES)?.peek(channel) ?? NO_MODES,
							autoApproved: (entry) =>
								services.find(MODES)?.autoApproved(entry),
						},
						...turnPolicy(options),
						sessions: context.sessions,
						imageTool: options.imageTool ?? "every-selection",
						agentTools: context.env.agentTools,
						...(runner ? { runner } : {}),
						...(context.env.shellEnv ? { shellEnv: context.env.shellEnv } : {}),
						agentDir: options.agentDir,
						modelRuntime: options.modelRuntime,
						dataDir: options.dataDir,
						model: options.model,
						thinking: options.thinking,
						...(options.effortPolicy
							? { effortPolicy: options.effortPolicy }
							: {}),
						effort: new EffortJudge({
							judge: providers.judge,
							brief: AGENT_BRIEF,
							fallback: options.thinking,
							threshold: options.judgeThreshold,
							logger,
						}),
						confirmations: heldActions,
						toolTiers: context.toolTiers,
						...(providers.filled.has("images")
							? { images: providers.images }
							: {}),
						stopping: () => context.queue.closed,
						draining: () => context.queue.draining ?? context.queue.closed,
						get agents() {
							return agents();
						},
						prompts,
						formatting,
						channelAttachment,
						logger,
						...(options.interimText
							? { interimText: options.interimText }
							: {}),
						...(options.interimPrimaryChars
							? { interimPrimaryChars: options.interimPrimaryChars }
							: {}),
					});
			context.services.provide(RUNTIME, running);
			return {
				services: [{ name: "runtime", stop: () => running.dispose?.() }],
			};
		},
	};
}

/** The deps a runtime provider gets, with `agents` read when asked, after the agent server bound it. */
function runtimeDeps(
	deps: Omit<RuntimeDeps, "agents"> & {
		agents: () => AgentSessions | undefined;
	},
): RuntimeDeps {
	const { agents, ...rest } = deps;
	return {
		...rest,
		get agents() {
			return agents();
		},
	};
}
