import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { agentInboxPlugin } from "../builtin/agent-inbox.ts";
import { agentServerPlugin, LOCAL_TEAM_ID } from "../builtin/agent-server.ts";
import { channelContextPlugin } from "../builtin/channel-context.ts";
import { completionsPlugin } from "../builtin/completions.ts";
import { discordFormerChannelOps, discordPlugin } from "../builtin/discord.ts";
import { discordAdminPlugin } from "../builtin/discord-admin.ts";
import { identityPlugin } from "../builtin/identity.ts";
import { modulesPlugin, schedulerPlugin } from "../builtin/modules.ts";
import { pollsPlugin } from "../builtin/polls.ts";
import { promptsPlugin } from "../builtin/prompts.ts";
import { runnerPlugin } from "../builtin/runner.ts";
import { seedsPlugin } from "../builtin/seeds.ts";
import { skillsPlugin } from "../builtin/skills.ts";
import {
	memoryPlugin,
	precheckPlugin,
	scheduleRunsPlugin,
	scheduleStorePlugin,
} from "../builtin/stores.ts";
import { threadsPlugin } from "../builtin/threads.ts";
import { workerSessionsPlugin } from "../builtin/worker-sessions.ts";
import { warnDeprecations } from "../config/access.ts";
import {
	type ResolvedConfig,
	type RoundtableConfig,
	resolveConfig,
} from "../config/config.ts";
import { conversationsPlugin } from "../conversations/conversations-plugin.ts";
import { ConfigError } from "../domain/errors.ts";
import { formatModelRef, type ModelRef } from "../domain/models.ts";
import type { ListenerConfig } from "../http/listeners.ts";
import { type JudgeModel, piJudgeModel } from "../judging/model-judge.ts";
import { JudgeError } from "../kernel/errors.ts";
import { createLogger, type LogEntry, type Logger } from "../kernel/log.ts";
import { modesPlugin } from "../modes/modes-plugin.ts";
import { ErrorReporter } from "../ops/error-reporter.ts";
import type { RoundtablePlugin } from "../plugin-api/plugin.ts";
import {
	BRIDGE_MEMORY_FIX,
	bridgeMemoryProblem,
	configuredCrowd,
	onClaudeBridge,
} from "../runtime/bridge-guard.ts";
import {
	type AgentSessionsSlot,
	agentSessionsSlot,
	runtimePlugin,
} from "../runtime/runtime-plugin.ts";
import { toolTiers } from "../runtime/tool-tiers.ts";
import type { RoundtableOptions } from "./host.ts";

/** What `defineRoundtable` returns: give both to `new Roundtable(options, plugins)`. */
export interface DefinedRoundtable {
	options: RoundtableOptions;
	plugins: RoundtablePlugin[];
}

/** Replaceable parts of the assembly, for a host that shares them with its own plugins. */
export interface DefineOverrides {
	/** Explicitly supply schedule evidence to opted-in managed sources. Does not register
	 * a source or change tool selection. Saves require a versioned precheck provider. */
	scheduleApprovals?: { firings?: true; saves?: true };
	/** Keep handoff provenance on built-in delegate_task reports outside named agent sessions.
	 * Off by default. The receiving claim must forward the background turn's provenance. */
	delegationHandoff?: true;
	/** The model login the process shares; by default one is opened in the agent directory. */
	modelRuntime?: ModelRuntime;
	/**
	 * Your own logger, when the process already has one. The host reports errors to `config.ops`'s
	 * agent and to `errorSink` from the logger it builds, so a logger given here forwards its own
	 * error lines to them if it should.
	 */
	logger?: Logger;
	/**
	 * Also receives every `error` and `fatal` log line of the logger the host builds, after the ops
	 * agent's report. It must not throw.
	 */
	errorSink?: (entry: LogEntry) => void;
	/** More HTTP listeners than the one `config.http` names, each with its own id. */
	listeners?: readonly ListenerConfig[];
	/** Receives the work a shutdown drain gave up on, before any service stops. */
	aborted?: (left: string[]) => Promise<void>;
}

const ASSETS = join(import.meta.dir, "../assets");

function readPrompt(path: string, key: string): string {
	let text: string;
	try {
		text = readFileSync(path, "utf8").trim();
	} catch (error) {
		throw new ConfigError(
			`config ${key}: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}. Create the file or fix the path.`,
		);
	}
	if (text === "")
		throw new ConfigError(
			`config ${key}: ${path} is empty. Write the prompt in it.`,
		);
	return text;
}

/** The judge's completion through the shared login, resolving the model when first asked. */
function judgeThrough(modelRuntime: ModelRuntime, ref: ModelRef): JudgeModel {
	const registry = new ModelRegistry(modelRuntime);
	return async (system, prompt) => {
		const model = registry.find(ref.provider, ref.id);
		if (!model)
			throw new JudgeError(
				`the judge's model ${formatModelRef(ref)} is not available; log in to its provider or change judge.model`,
			);
		return piJudgeModel(modelRuntime, model)(system, prompt);
	};
}

/** The listener `config.http` names: its unix socket when it has one, else its TCP port. */
function publicListener(
	http: NonNullable<ResolvedConfig["http"]>,
): ListenerConfig {
	if (http.socketPath)
		return {
			id: "public",
			socketPath: http.socketPath,
			...(http.socketMode === undefined ? {} : { mode: http.socketMode }),
		};
	return {
		id: "public",
		port: http.port,
		...(http.hostname ? { hostname: http.hostname } : {}),
	};
}

/**
 * The owner the Discord parts act for: the primary owner, by the Discord user id among their
 * identities, until those parts follow each turn's principal.
 */
export function discordOwnerOf(
	config: ResolvedConfig,
): ResolvedConfig["owner"] {
	return {
		...config.owner,
		id: config.primaryOwner.discordId ?? config.owner.id,
	};
}

/** The Discord bot and its administration, each in its place in the plugin list. */
interface DiscordAssembly {
	discord: RoundtablePlugin;
	admin: RoundtablePlugin[];
}

function discordAssembly(
	config: ResolvedConfig,
	discord: NonNullable<ResolvedConfig["discord"]>,
): DiscordAssembly {
	const owner = discordOwnerOf(config);
	return {
		discord: discordPlugin({
			token: discord.token,
			ownerId: owner.id,
			ownerName: owner.name,
			rootCommand: discord.rootCommand,
			...(discord.guild ? { agentGuild: discord.guild } : {}),
			...(discord.guild && discord.entryChannel
				? { entryChannel: discord.entryChannel }
				: {}),
			dataDir: config.dataDir,
			...(discord.refusalHint === undefined
				? {}
				: { refusalHint: discord.refusalHint }),
			channelContext: discord.channelContext,
			...(discord.peerBots ? { peerBots: discord.peerBots } : {}),
			...(discord.freshMarker === undefined
				? {}
				: { freshMarker: discord.freshMarker }),
			...(discord.formatting === undefined
				? {}
				: { formatting: discord.formatting }),
			...(discord.memberEvents ? { memberEvents: true } : {}),
			...(discord.voice ? { voice: true } : {}),
			cardGraceMs: discord.cardGraceSeconds * 1_000,
			cardCopies: discord.cardCopies,
			...(discord.attachmentRead
				? { attachmentRead: discord.attachmentRead }
				: {}),
			...(discord.catchUp ? { catchUp: discord.catchUp } : {}),
		}),
		admin: discord.admin ? [discordAdminPlugin({ owner })] : [],
	};
}

/** The id the team's rows are stored under: the configured one, else the agent guild's, else `local`. */
function teamIdOf(config: ResolvedConfig): string {
	return config.team.id ?? config.discord?.guild ?? LOCAL_TEAM_ID;
}

/**
 * The agent server and what only it uses, each in its place in the plugin list: the skills addon
 * and the seed agents. Its team lives in the Discord guild `discord.guild` names when there is one,
 * and otherwise in the rooms of the surfaces that host them.
 */
interface AgentAssembly {
	skills: RoundtablePlugin[];
	agentServer: RoundtablePlugin;
	/** Absent when no agent is configured: a plugin that adds nothing is refused by the registry. */
	seeds?: RoundtablePlugin;
}

function agentAssembly(
	config: ResolvedConfig,
	shared: {
		modelRuntime: ModelRuntime;
		agentSessions: AgentSessionsSlot;
		errorReporter: ErrorReporter | undefined;
	},
): AgentAssembly {
	const { name, discord } = config;
	const owner = discordOwnerOf(config);
	const teamId = teamIdOf(config);
	const sharedPrompt = config.prompts.shared
		? readPrompt(config.prompts.shared, "prompts.shared")
		: readPrompt(join(ASSETS, "prompts", "shared.md"), "prompts.shared");
	const guest = config.prompts.guest
		? readPrompt(config.prompts.guest, "prompts.guest")
		: readPrompt(join(ASSETS, "prompts", "shared-guest.md"), "prompts.guest");
	const { errorReporter } = shared;
	return {
		skills: config.skills
			? [
					skillsPlugin({
						guildId: teamId,
						reposDir: config.skills.reposDir ?? join(config.dataDir, "repos"),
						writtenDir: join(config.dataDir, "skills"),
						builtinDir: config.skills.builtinDir ?? join(ASSETS, "skills"),
						packages: config.skills.packages ?? [],
					}),
				]
			: [],
		agentServer: agentServerPlugin({
			teamId,
			formerTeamIds: config.team.formerIds,
			// Without the agent guild the team lives in the app's rooms, as on a host without Discord.
			// With the agent guild the Discord plugin names the coordinator by its entry channel.
			...(discord?.guild
				? {
						placeSpaces: [{ surface: "discord", space: discord.guild }],
						formerChannelOps: discordFormerChannelOps(discord.guild),
					}
				: config.coordinator
					? { coordinator: config.coordinator }
					: {}),
			owner,
			assistant: name,
			modelRuntime: shared.modelRuntime,
			dataDir: config.dataDir,
			model: config.model,
			judgeThreshold: config.judge.threshold,
			agents: shared.agentSessions,
			workDir: config.workDir,
			scratchDir: config.scratchDir,
			shellUser: userInfo().username,
			prompts: { shared: sharedPrompt, guest },
			...(discord?.agentMemory ? { memory: discord.agentMemory } : {}),
			...(discord?.agentSpeakers ? { speakers: discord.agentSpeakers } : {}),
			...(discord?.attachmentDownload
				? { attachmentDownload: discord.attachmentDownload }
				: {}),
			// The pictures are public on the listener only where a public address reaches it.
			...(config.http ? { avatarListener: "public" } : {}),
			...(config.http?.publicUrl ? { avatarUrl: config.http.publicUrl } : {}),
			...(config.characters.refreshAvatars ? { refreshAvatars: true } : {}),
			avatarReference: join(ASSETS, "neutral.png"),
			avatarNeutral: join(ASSETS, "neutral.png"),
			...(config.routing ? { routing: config.routing } : {}),
			helpers: config.helpers,
			// An ops agent's reports are the agent server's to deliver.
			...(errorReporter && "agent" in errorReporter.destination
				? { errorReporter }
				: {}),
		}),
		...(config.agents.length > 0 ? { seeds: seedsPlugin(config.agents) } : {}),
	};
}

/**
 * The host's options and the plugin list of a configured bot: the built-in plugins in their
 * fixed order (each service one provides is read by the ones after it), then the operator's, then the scheduler, so a due schedule fires only once
 * everything it reaches runs. The memory, Discord administration, and skills addons are left out
 * when the configuration switches them off. With `agentServer: false` the agent server, its
 * seeds and the skills addon are left out of a Discord host. Without `discord` the Discord plugins are left out,
 * and the skills, the agent server and its seeds stay only when `agents` are configured: their
 * team then lives in the rooms of the surfaces that host them, and the runtime still runs every
 * turn of `context.turns`. Configuration mistakes stop here, naming the key and the fix.
 */
export async function defineRoundtable(
	input: RoundtableConfig,
	overrides: DefineOverrides = {},
): Promise<DefinedRoundtable> {
	const config = resolveConfig(input);
	const { name, owner, discord } = config;
	const crowd = configuredCrowd(config.access, config.plugins);
	// Nothing here touches the process: the host applies the environment when it runs.
	const modelRuntime =
		overrides.modelRuntime ??
		(await ModelRuntime.create({
			authPath: join(config.agentDir, "auth.json"),
			modelsPath: join(config.agentDir, "models.json"),
		}));
	const registry = new ModelRegistry(modelRuntime);
	const errorReporter = config.ops
		? new ErrorReporter({
				destination: config.ops,
				app: name,
				configKey: config.opsKey === "ops" ? "ops.conversation" : config.opsKey,
			})
		: undefined;
	const { errorSink } = overrides;
	const logger: Logger =
		overrides.logger ??
		createLogger(
			config.slug,
			errorReporter || errorSink
				? (entry) => {
						errorReporter?.record(entry);
						errorSink?.(entry);
					}
				: undefined,
		);
	if (config.memory && crowd && onClaudeBridge(config.model))
		logger.warn(
			{},
			`${bridgeMemoryProblem(formatModelRef(config.model), crowd)} ${BRIDGE_MEMORY_FIX}`,
		);
	warnDeprecations(logger, config.deprecations);
	// The agent server hands the runtime its per-agent settings once it sets up.
	const agentSessions = agentSessionsSlot();
	const assembly = discord ? discordAssembly(config, discord) : undefined;
	// The agent server runs with Discord, and without it whenever agents are configured;
	// `agentServer: false` leaves it out, with the skills addon and the seeds.
	const agentTeam = config.agentServer
		? agentAssembly(config, { modelRuntime, agentSessions, errorReporter })
		: undefined;
	return {
		options: {
			logger,
			autonomy: config.autonomy,
			environment: {
				locale: config.locale,
				timeZone: config.timeZone,
				assistant: name,
				rootCommand: config.slug,
				agentDir: config.agentDir,
				scratchDir: config.scratchDir,
				...(input.shellEnv ? { shellEnv: input.shellEnv } : {}),
				characterSkins: config.characters.skins,
				agentTools: config.agentTools,
				...(config.runner ? { runner: config.runner } : {}),
			},
			database: { url: config.databaseUrl },
			dataDir: config.dataDir,
			...(config.attachments.retention
				? { attachments: { retention: config.attachments.retention } }
				: {}),
			toolTiers: toolTiers(config.toolTiers, logger),
			listeners: [
				...(config.http ? [publicListener(config.http)] : []),
				...(overrides.listeners ?? []),
			],
			judgeModel: judgeThrough(modelRuntime, config.judge.model),
			apiKey: (provider) => registry.getApiKeyForProvider(provider),
			drain: {
				limitMs: config.drainMs,
				abortGraceMs: config.abortGraceMs,
				refuseWaitingMs: config.refuseWaitingMs,
			},
			...(discord?.peerBots ? { peerBots: discord.peerBots } : {}),
			...(overrides.aborted ? { aborted: overrides.aborted } : {}),
		},
		plugins: [
			identityPlugin({
				rules: config.access,
				plugins: config.plugins,
				profiles: config.profiles,
			}),
			...(config.memory ? [memoryPlugin({ owner })] : []),
			scheduleStorePlugin(),
			scheduleRunsPlugin(),
			precheckPlugin(),
			// Before the agent server and the operator's plugins, which register the texts the owner edits.
			promptsPlugin({ guildId: teamIdOf(config) }),
			// Before Discord, whose services hand out its instance, and the modules and agent server that use it.
			threadsPlugin({ dataDir: config.dataDir }),
			channelContextPlugin(),
			...(assembly ? [assembly.discord] : []),
			modulesPlugin({
				owner,
				assistant: name,
				modelRuntime,
				agentDir: config.agentDir,
				dataDir: config.dataDir,
				delegation: config.delegation,
				delegationHandoff: overrides.delegationHandoff,
				perPrincipal: config.background.perPrincipal,
				managedSaves: overrides.scheduleApprovals?.saves,
				// A conversation's reports are the modules' to deliver.
				...(errorReporter && "conversation" in errorReporter.destination
					? { errorReporter }
					: {}),
			}),
			workerSessionsPlugin({
				modelRuntime,
				agentDir: config.agentDir,
				dataDir: config.dataDir,
				delegation: config.delegation,
			}),
			completionsPlugin(modelRuntime),
			...(assembly?.admin ?? []),
			...(agentTeam?.skills ?? []),
			conversationsPlugin(
				undefined,
				config.conversations.keepDays,
				config.conversations.keep,
			),
			modesPlugin(),
			// Before the runtime and the agent server, whose sessions run their shells in it.
			...(config.runner ? [runnerPlugin({ dataDir: config.dataDir })] : []),
			runtimePlugin({
				imageTool: config.imageTool,
				owner,
				modelRuntime,
				agentDir: config.agentDir,
				dataDir: config.dataDir,
				model: config.model,
				thinking: config.thinking,
				judgeThreshold: config.judge.threshold,
				...(config.effortPolicy ? { effortPolicy: config.effortPolicy } : {}),
				agents: agentSessions,
				interimText: config.interimText,
				interimPrimaryChars: config.interimPrimaryChars,
				turnTimeoutMs: config.turnLimits.timeoutMs,
				turnMaxMs: config.turnLimits.maxMs,
				turnTimeoutCardMs: config.turnLimits.cardMs,
				autonomy: config.autonomy,
				memory: config.memory,
				...(crowd ? { crowd } : {}),
			}),
			...(agentTeam
				? [agentTeam.agentServer, ...(agentTeam.seeds ? [agentTeam.seeds] : [])]
				: []),
			agentInboxPlugin(name),
			...config.plugins,
			schedulerPlugin(overrides.scheduleApprovals?.firings),
			// After everything a poll's result turn reaches, as the scheduler is.
			pollsPlugin(),
		],
	};
}
