import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type ExtensionFactory,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { ownerAttachmentDir } from "../attachments/attachment-dir.ts";
import { DISCORD, type DiscordServices } from "../builtin/discord.ts";
import { TASK_LEDGER } from "../builtin/task-ledger.ts";
import { type RoundtableConfig, resolveConfig } from "../config/config.ts";
import type { ConversationPort } from "../contract/channels.ts";
import type { AgentRuntime } from "../contract/runtime.ts";
import type { ChatSurface } from "../contract/surface.ts";
import { discordAgentGuild } from "../discord/agent-guild.ts";
import { CommandCollection } from "../discord/command-collection.ts";
import type { ComposedCommands } from "../discord/compose-commands.ts";
import type { DiscordConnection } from "../discord/connection.ts";
import { discordDirectChannel } from "../discord/direct-channel.ts";
import type {
	CommandGuard,
	InteractionContribution,
} from "../discord/interaction-module.ts";
import { commandGuard, ownerRootCommand } from "../discord/owner-command.ts";
import type { DiscordPoster } from "../discord/poster/poster.ts";
import type { DiscordVoice } from "../discord/voice/voice.ts";
import type { TurnResult } from "../domain/conversation.ts";
import type {
	AgentTurnScope,
	ChannelKey,
	SessionContext,
} from "../domain/sessions.ts";
import { taskHistoryWriter } from "../domain/task-history.ts";
import { bindTodoRuntime } from "../domain/todo-runtime.ts";
import { defineRoundtable, discordOwnerOf } from "../host/define-roundtable.ts";
import { Roundtable } from "../host/host.ts";
import { type Speaker, THE_SPEAKER } from "../identity/speakers.ts";
import { silentLogger } from "../kernel/log.ts";
import type { HoldDescription } from "../plugin-api/holds.ts";
import type { PluginContext, RoundtablePlugin } from "../plugin-api/plugin.ts";
import { IDENTITY } from "../plugin-api/services.ts";
import { toolTurn } from "../plugin-api/tool-turn.ts";
import { CompactionTiers } from "../runtime/compaction-tiers.ts";
import { privateCompaction } from "../runtime/extensions/private-memory.ts";
import { sessionExtensions } from "../runtime/runtime-types.ts";
import { testDatabaseUrl } from "./database.ts";
import { fakeDiscordPoster } from "./fake-poster.ts";
import { callRegisteredTool, registeredTools, toolNamed } from "./run-tool.ts";

export interface TestHostOptions {
	/**
	 * Over a test configuration: the owner Ada in `access`, a guild, a temporary `dataDir`, and
	 * the test database (`ROUNDTABLE_TEST_DATABASE_URL`). Giving the 0.8 `owner` or `speakers`
	 * replaces the default `access`.
	 */
	config?: Partial<RoundtableConfig>;
	/** The app's plugins, after the built-in ones, as `defineRoundtable` places them. */
	plugins?: readonly RoundtablePlugin[];
	/** The runtime every turn runs on; by default one that answers "" and builds no Pi session. */
	runtime?: AgentRuntime;
	/** Opt a test double into isolated item turns; never pass a production runtime. */
	isolatedTodos?: boolean;
	/** Credentials by provider; an unlisted provider has none, whatever login the machine holds. */
	apiKeys?: Readonly<Record<string, string>>;
	/**
	 * What the stand-in Discord hands out. `false` boots a host without Discord: no `discord`,
	 * `http`, or `agents` in the configuration, so no Discord plugin and no agent server.
	 */
	discord?:
		| false
		| (Partial<
				Pick<
					DiscordConnection,
					"agentChannels" | "ownerChannel" | "channelInfo"
				>
		  > & {
				/** What `DISCORD.poster` is; by default a `fakeDiscordPoster()`. */
				poster?: DiscordPoster;
				/** What `DISCORD.voice` is, such as a `fakeDiscordVoice()`; by default none, as with `discord.voice` off. */
				voice?: DiscordVoice;
		  });
}

export interface TestHost {
	/** A probe plugin's context, set up after every other plugin. */
	context: PluginContext;
	/** The host's conversations, as a surface would drive them. */
	conversations: ConversationPort;
	commands: {
		/** Every slash-command contribution the plugins handed Discord, in the order added. */
		added: readonly InteractionContribution[];
		/** The tree Discord would register under the root command; closes the collection to later additions. */
		composed(): ComposedCommands;
	};
	/** The tools each extension of a session registers, in plan order; the owner's session unless a scope is given. */
	sessionTools(
		scope?: AgentTurnScope,
	): Promise<{ extension: string; tools: string[] }[]>;
	/** A session context as the runtime builds it, with the real compaction wrapper. */
	sessionContext(scope?: AgentTurnScope): SessionContext;
	/**
	 * Runs a contributed tool in the owner's session as `speaker` on `channel` (the owner's channel
	 * by default), as `testPlugin`'s `runTool` does, and gives the text the model would read. A tool
	 * that throws throws here, a refusal (`ToolRefusal`) comes back as the text the model reads, and a
	 * tool no plugin added throws a PluginError.
	 */
	runTool(
		name: string,
		args: Record<string, unknown>,
		options?: { speaker?: Speaker; channel?: ChannelKey; origin?: string },
	): Promise<string>;
	/**
	 * What the tool's hold would show for the call, asked as a turn of `speaker` on `channel` asks
	 * it, or undefined when the call runs without an approval.
	 */
	hold(
		name: string,
		args: Record<string, unknown>,
		options?: { speaker?: Speaker; channel?: ChannelKey },
	): Promise<HoldDescription | undefined>;
	/** Seed a visible request and result on this test host's live task link without a model turn. */
	seedTaskTurn(
		principalId: string,
		conversationId: string,
		text: string,
		result: TurnResult,
	): Promise<void>;
	/** Stops the host, services first-started last. */
	stop(): Promise<void>;
}

/** The test host's owner, Ada, as `access` writes her: her principal is her Discord user id. */
const TEST_ACCESS: NonNullable<RoundtableConfig["access"]> = {
	owners: [
		{
			name: "Ada",
			principal: "100000000000000001",
			identities: ["discord:100000000000000001"],
		},
	],
};

function defaultConfig(withDiscord: boolean): RoundtableConfig {
	const dataDir = mkdtempSync(join(tmpdir(), "roundtable-test-host-"));
	if (!withDiscord)
		return {
			access: TEST_ACCESS,
			database: { url: testDatabaseUrl },
			dataDir,
			model: "anthropic/claude-sonnet-5-5",
		};
	return {
		access: TEST_ACCESS,
		discord: {
			token: "token",
			guild: "900000000000000001",
			entryChannel: "900000000000000002",
		},
		database: { url: testDatabaseUrl },
		dataDir,
		model: "anthropic/claude-sonnet-5-5",
		http: {
			publicUrl: "https://bot.example.com",
			socketPath: join(dataDir, "public.sock"),
		},
		agents: [
			{
				name: "librarian",
				displayName: "Librarian",
				prompt: "You keep the reading list.",
				avatarPrompt: "A calm librarian",
			},
		],
	};
}

/** A runtime that answers nothing, so the agent server builds no Pi session. */
function quietRuntime(): AgentRuntime {
	return {
		runTurn: async () => ({ ok: true, text: "" }),
		steer: async () => false,
		stop: () => false,
		startFresh: async () => undefined,
		deleteConversation: async () => undefined,
		pendingConfirmation: () => undefined,
		heldActions: async () => undefined,
		recentTranscript: async () => [],
	};
}

/** A Discord that connects to nothing, recording the commands added to it, standing in for the built-in plugin that does. */
export function standInDiscord(
	commands: CommandCollection,
	guard: CommandGuard,
	given: Exclude<TestHostOptions["discord"], false>,
	/** The primary owner's Discord user id, whose direct messages are the owner channel. */
	ownerId: string,
	/** What `DISCORD.channelContext` answers; by default no context, as on a host with it off. */
	channelContext: DiscordServices["channelContext"] = async () => undefined,
	/** The agent guild, which makes the stand-in contribute Discord's place provider over `agentChannels`, as the built-in plugin does with one. */
	agentGuild?: string,
	/** The channel the coordinator lives in, as the built-in plugin gives it with an agent guild. */
	entryChannel?: string,
): RoundtablePlugin {
	const surface: ChatSurface = {
		surface: "discord",
		start: async () => undefined,
		sendReply: async () => undefined,
		// What the agents' claim reads through `CHANNEL_CONTEXT`, as the Discord surface answers it.
		channelContext: (message, options) => channelContext(message, options),
	};
	return {
		name: "test-discord",
		provides: [DISCORD],
		replaces: [DISCORD],
		setup: ({ services, dashboard }) => {
			const identity = services.find(IDENTITY);
			const { poster, voice, ...overrides } = given ?? {};
			const ownerChannel =
				overrides.ownerChannel ?? (async () => "discord:owner-dm" as const);
			// Each person's direct messages, as the Discord plugin's provider reaches them; the owner's is the owner channel.
			const direct = discordDirectChannel({
				directChannel: async (userId) =>
					userId === ownerId ? ownerChannel() : `discord:dm-${userId}`,
				sendDirect: async () => undefined,
				...(identity ? { identity } : {}),
				ownerId,
			});
			// SAFETY: the plugins after it read only these members while they set up; the rest is read when a tool runs, which a test host does not do.
			const connection = {
				agentChannels: () => ({}),
				agentDashboard: () => ({ show: async () => undefined }),
				onChannelDeleted: () => undefined,
				ownerChannel: async () => "discord:owner-dm",
				ownerOperations: () => ({}),
				...overrides,
			};
			services.provide(DISCORD, {
				connection,
				commands: commands.registrar,
				guard,
				threads: { open: async () => undefined, sweep: async () => undefined },
				poster: poster ?? fakeDiscordPoster(),
				channelContext,
				...(voice ? { voice } : {}),
			} as unknown as DiscordServices);
			// Discord's side of the agent guild, as the built-in plugin contributes it with one, over a board that shows nothing.
			const guild = agentGuild
				? discordAgentGuild(
						{ services, dashboard, logger: silentLogger() },
						{
							guild: agentGuild,
							...(entryChannel === undefined ? {} : { entryChannel }),
							// SAFETY: a stand-in's provider is read for keys, and a test host does not run the tools; nothing asks the channels.
							connection: connection as never,
						},
					)
				: undefined;
			return { ...guild, surfaces: [surface], directChannels: [direct] };
		},
	};
}

const noop: ExtensionFactory = () => undefined;
/** The core's own extensions, which a session here does not load: only the plugins' registrations are listed. */
const CORE_EXTENSIONS = {
	readAttachment: noop,
	confirmationGate: noop,
	askUser: noop,
	selfCompactGuard: noop,
	privateMemory: noop,
	surfaceFormatting: noop,
	activeTools: noop,
};

/**
 * Boots `defineRoundtable` over the test database with Discord and the runtime standing in, so
 * a test sees the built-in plugins and the app's plugins as a host runs them. It needs
 * PostgreSQL: run it under `describeDb`. Stop it when the test ends.
 */
export async function testHost(
	options: TestHostOptions = {},
): Promise<TestHost> {
	const commands = new CommandCollection();
	const runtime = options.runtime ?? quietRuntime();
	if (options.isolatedTodos) bindTodoRuntime(runtime);
	let captured: PluginContext | undefined;
	const probe: RoundtablePlugin = {
		name: "probe",
		setup: (context) => {
			captured = context;
			return { services: [{ name: "probe" }] };
		},
	};
	const withDiscord = options.discord !== false;
	const given = options.discord === false ? undefined : options.discord;
	const defaults = defaultConfig(withDiscord);
	// A test that writes the 0.8 owner or speakers gets them in place of the default access.
	if (options.config?.owner || options.config?.speakers) delete defaults.access;
	const base: RoundtableConfig = { ...defaults, ...options.config };
	const resolved = resolveConfig(base);
	const rootCommand = resolved.slug;
	// Like the Discord plugin's, the guard asks the host's identity service, once the host is up.
	const identity = () => captured?.services.find(IDENTITY);
	const guard = commandGuard({
		ownerId: discordOwnerOf(resolved).id,
		identity: {
			resolve: async (facts, scope) => identity()?.resolve(facts, scope),
			owners: async () => (await identity()?.owners()) ?? [],
			identities: async (principalId) =>
				(await identity()?.identities(principalId)) ?? [],
		},
		root: rootCommand,
		logger: silentLogger(),
	});
	const config: RoundtableConfig = {
		...base,
		plugins: [
			...(withDiscord
				? [
						standInDiscord(
							commands,
							guard,
							given,
							discordOwnerOf(resolved).id,
							undefined,
							resolved.discord?.guild,
							resolved.discord?.entryChannel,
						),
					]
				: []),
			{
				name: "test-runtime",
				providers: { runtime: () => runtime },
				setup: () => ({}),
			},
			...(options.plugins ?? []),
			probe,
		],
	};
	const defined = await defineRoundtable(config, { logger: silentLogger() });
	const apiKeys = options.apiKeys ?? {};
	const roundtable = new Roundtable(
		{
			...defined.options,
			apiKey: async (provider) =>
				Object.hasOwn(apiKeys, provider) ? apiKeys[provider] : undefined,
		},
		defined.plugins,
	);
	await roundtable.run();
	if (!captured) throw new Error("the probe was not set up");
	const context = captured;
	// Without Discord the owner's session is a conversation of a plugin's surface.
	const ownerChannel = withDiscord
		? await (given?.ownerChannel ?? (async () => "discord:owner-dm" as const))()
		: ("test:owner" as const);
	let tools: string | undefined;
	/** The directory the tool runs of this host keep their attachments in; made on the first run. */
	const attachmentDir = () =>
		(tools ??= mkdtempSync(join(tmpdir(), "roundtable-test-host-tools-")));
	/** The owner's session as a tool call of `call` finds it: that speaker on that channel. */
	const toolSession = (call?: {
		speaker?: Speaker;
		channel?: ChannelKey;
		origin?: string;
	}): SessionContext => {
		const channel = call?.channel ?? ownerChannel;
		return {
			...sessionContext(),
			homeChannel: channel,
			turnChannel: channel,
			attachmentDir: ownerAttachmentDir(attachmentDir(), channel),
			speaker: () => call?.speaker,
			origin: () => call?.origin,
		};
	};
	/** A group seat's turns run in the group's channel; an agent's in its own. */
	const turnChannelOf = (scope?: AgentTurnScope) =>
		scope?.group ? scope.session : scope?.home;
	const sessionContext = (scope?: AgentTurnScope): SessionContext => {
		const tiers = new CompactionTiers(
			SessionManager.inMemory(tmpdir()),
			() => undefined,
			context.sessions().plan.compaction?.engine,
		);
		const built: SessionContext = {
			kind: scope ? "agent" : "owner",
			homeChannel: scope?.home ?? ownerChannel,
			turnChannel: turnChannelOf(scope) ?? ownerChannel,
			// Shared, as the runtime makes it, so its compactor summarizes no one's private memory.
			compaction: {
				wrap: (compactor) =>
					tiers.wrapCompactor(
						compactor,
						() => undefined,
						(event) =>
							privateCompaction(
								event.preparation,
								event.branchEntries.flatMap((entry) =>
									entry.type === "message" ? [entry.message] : [],
								),
							),
					),
			},
			conversation: { visibility: "shared" },
			addressee: THE_SPEAKER,
			memory: "speaker",
			speaker: () => undefined,
			byMessage: () => false,
			messageSource: () => undefined,
			runTask: async () => {
				throw new Error("a test host session cannot run tasks");
			},
		};
		if (scope) built.agent = scope;
		return built;
	};
	return {
		context,
		conversations: context.conversations,
		commands: {
			added: commands.added(),
			composed: () => commands.compose(ownerRootCommand(rootCommand)),
		},
		sessionTools: async (scope) => {
			const tools: { extension: string; tools: string[] }[] = [];
			for (const extension of sessionExtensions(
				context.sessions().plan,
				sessionContext(scope),
				CORE_EXTENSIONS,
			))
				tools.push({
					extension: extension.name,
					tools: (await registeredTools(extension.factory)).map(
						(tool) => tool.name,
					),
				});
			return tools;
		},
		sessionContext,
		runTool: async (name, args, call) => {
			const channel = call?.channel ?? ownerChannel;
			const session = toolSession(call);
			const tools = [];
			for (const extension of sessionExtensions(
				context.sessions().plan,
				session,
				CORE_EXTENSIONS,
			))
				tools.push(...(await registeredTools(extension.factory)));
			const result = await callRegisteredTool(
				toolNamed(tools, name),
				args,
				context.surfaces.of(channel)?.supportsFiles === true,
			);
			return result.text;
		},
		hold: async (name, args, call) =>
			context
				.sessions()
				.holds.inTurn?.(name, args, {}, toolTurn(toolSession(call), undefined)),
		async seedTaskTurn(principalId, conversationId, text, result) {
			const speaker = await context.services
				.get(IDENTITY)
				.speakerFor(principalId);
			const book = context.services.get(TASK_LEDGER).forOwner(speaker);
			const session = await book.resolveSession(conversationId);
			const write = taskHistoryWriter(book);
			if (!session || !write)
				throw new Error("No live task session on this test host");
			const finish = await write({
				principalId,
				channel: `agenttask:${conversationId}`,
				session,
				turnId: crypto.randomUUID(),
				role: "user",
				text,
			});
			await finish(result);
		},
		stop: async () => {
			await roundtable.shutdown("test");
			for (const dir of [tools, defaults.dataDir])
				if (dir) rmSync(dir, { recursive: true, force: true });
			tools = undefined;
		},
	};
}

/** The default delegation worker reads pi-web-access, which a checkout has and the exported package does not list. */
export function hasWebAccess(): boolean {
	try {
		import.meta.resolve("pi-web-access/package.json");
		return true;
	} catch {
		return false;
	}
}
