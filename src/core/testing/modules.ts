import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { SQL } from "bun";
import { DISCORD, type DiscordServices } from "../builtin/discord.ts";
import { discordAdminPlugin } from "../builtin/discord-admin.ts";
import { type ModulesOptions, modulesPlugin } from "../builtin/modules.ts";
import { skillsPlugin } from "../builtin/skills.ts";
import { memoryPlugin } from "../builtin/stores.ts";
import type { BackgroundTurn, ConversationPort } from "../contract/channels.ts";
import type { ConversationRegistry } from "../conversations/conversation-registry.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { IdentityService } from "../identity/identity-service.ts";
import type { Principal } from "../identity/principal-store.ts";
import type { Tier } from "../identity/speakers.ts";
import { silentLogger } from "../kernel/log.ts";
import type { SkillStore } from "../modules/skills/skill-store.ts";
import type {
	Contribution,
	PluginContext,
	RoundtablePlugin,
} from "../plugin-api/plugin.ts";
import { pluginContext } from "../plugin-api/plugin-context.ts";
import type {
	AgentServer,
	MemoryStore,
	ScheduleStore,
} from "../plugin-api/services.ts";
import {
	AGENTS,
	CONVERSATIONS,
	IDENTITY,
	MEMORY,
	SCHEDULES,
	THREADS,
} from "../plugin-api/services.ts";
import {
	type DirectChannelProvider,
	directChannelsPort,
} from "../presence/direct-channels.ts";
import { ServiceRegistry } from "../registry/services.ts";
import { surfacePort } from "../routing/surface-port.ts";
import { toolTiers } from "../runtime/tool-tiers.ts";
import { PERSONAL_TARGET } from "../shared/personal-target.ts";
import type { DispatchThreads } from "../threads/dispatch-threads.ts";

/** What the modules' tools did, for a test to read. */
export interface ModuleRecord {
	/** Where each delegation job's thread opened. */
	threadOrigins: (ChannelKey | undefined)[];
	/** The background turns handed to the conversation port, in delivery order. */
	reportTurns: BackgroundTurn[];
	readonly reportChannels: ChannelKey[];
	/** How often anything asked the connection for the primary owner's messages, which the modules no longer read. */
	ownerChannelAsked: number;
	/** Whose direct channel was asked for, in order. */
	directAsked: string[];
	/** The notices sent through a direct channel, by principal. */
	notified: { principalId: string; text: string }[];
	/** What was posted on the surface, by channel. */
	posted: { channel: ChannelKey; text: string }[];
}

export const OWNER_CHANNEL: ChannelKey = "discord:owner-dm";

/** The primary owner the modules serve: principal "1". */
export const MODULES_OWNER = {
	id: "1",
	name: "Owner",
	pronouns: { subject: "they", object: "them", possessive: "their" },
};

/** The direct messages the stand-in Discord provider reaches by default: the owner's, principal "1". */
const DIRECT: Readonly<Record<string, ChannelKey>> = { "1": OWNER_CHANNEL };

/** The modules plugin set up over stand-in stores and surface; returns its contribution and the record. */
export async function setUpModules(
	options: {
		agentChannelOf?: (name: string) => ChannelKey;
		/** Whether Discord is there; default true. A host without it has no owner's messages. */
		discord?: boolean;
		/** Whether a plugin contributes the owner's background target, as the agent server does; default true. */
		ownerTarget?: boolean;
		/** Route each recorded report through a real queue and claim when supplied. */
		background?: ConversationPort["background"];
		/** Whether a claim owns a channel; by default the Discord channels are owned and no other. */
		owns?: (channel: ChannelKey) => boolean;
		/** Whether the claim owning a channel takes background turns; by default every owned channel's does. */
		takesBackground?: (channel: ChannelKey) => boolean;
		/** Whether the claim owning a channel takes the host's own turns; by default every owned channel's does. */
		takesSystemReports?: (channel: ChannelKey) => boolean;
		errorReporter?: ModulesOptions["errorReporter"];
		/** The schedules the tools keep; by default a stub that answers nothing. */
		schedules?: ScheduleStore;
		/** The conversations the host records, which say whose a conversation is; by default none is recorded. */
		conversations?: Pick<ConversationRegistry, "get">;
		/**
		 * Each principal's direct messages on the stand-in Discord provider, the host's only direct
		 * channel; by default the owner's are `OWNER_CHANNEL`, and without Discord there is none.
		 */
		direct?: Readonly<Record<string, ChannelKey | Promise<ChannelKey>>>;
		/**
		 * Whether the stand-in provider reaches the network, read at each `reaches`, which throws
		 * while it does not; `knows` answers from its records either way. Default always.
		 */
		online?: () => boolean;
		/** The host's owners, as `IDENTITY` lists them; by default there is no identity service. */
		owners?: readonly Principal[];
		/** The operator's tool tiers; by default none, so notify stays the owners'. */
		toolTiers?: Readonly<Record<string, Tier>>;
		/** Use the assembled modules plugin instead of building one here. */
		plugin?: RoundtablePlugin;
		/** The modules' options besides the test's own. */
		modules?: Partial<ModulesOptions>;
	} = {},
): Promise<{
	plugin: RoundtablePlugin;
	contribution: Contribution;
	record: ModuleRecord;
	services: ServiceRegistry;
}> {
	const record: ModuleRecord = {
		threadOrigins: [],
		reportTurns: [],
		get reportChannels() {
			return this.reportTurns.map((turn) => turn.channel);
		},
		ownerChannelAsked: 0,
		directAsked: [],
		notified: [],
		posted: [],
	};
	const direct =
		options.direct ?? (options.discord === false ? undefined : DIRECT);
	const providers: DirectChannelProvider[] = direct
		? [
				{
					name: "discord",
					label: "a direct message on Discord",
					knows: async (principalId) => direct[principalId] !== undefined,
					reaches: async (principalId) => {
						record.directAsked.push(principalId);
						if (options.online?.() === false)
							throw new Error("Discord is unreachable");
						return direct[principalId];
					},
					deliver: async (principalId, text) =>
						void record.notified.push({ principalId, text }),
				},
			]
		: [];
	const plugin =
		options.plugin ??
		modulesPlugin({
			owner: MODULES_OWNER,
			assistant: "Assistant",
			// SAFETY: a worker of the test's own replaces the one that would read the runtime.
			modelRuntime: {} as ModelRuntime,
			agentDir: "/tmp/agent",
			dataDir: "/tmp/data",
			delegation: {
				model: { provider: "test", id: "worker" },
				thinking: "low",
				worker: { run: async () => "found it" },
			},
			...(options.errorReporter
				? { errorReporter: options.errorReporter }
				: {}),
			...options.modules,
		});
	const services = new ServiceRegistry([plugin]);
	// SAFETY: the tools under test read no store; each stub is asked for nothing else.
	services.preset(MEMORY, {} as MemoryStore);
	services.preset(SCHEDULES, options.schedules ?? ({} as ScheduleStore));
	if (options.conversations)
		// SAFETY: the schedule tools only read a conversation's record.
		services.preset(
			CONVERSATIONS,
			options.conversations as unknown as ConversationRegistry,
		);
	if (options.owners) {
		const owners = options.owners;
		// SAFETY: the modules ask the identity service for the owners and a principal by id only.
		services.preset(IDENTITY, {
			owners: async () => owners,
			principal: async (id: string) => owners.find((owner) => owner.id === id),
		} as unknown as IdentityService);
	}
	if (options.agentChannelOf)
		// SAFETY: the schedule tools ask the agent team for a channel and nothing else.
		services.preset(AGENTS, {
			team: { channelOf: options.agentChannelOf },
		} as unknown as AgentServer);
	if (options.discord !== false) {
		// SAFETY: the tools under test use the connection's owner channel only.
		services.preset(DISCORD, {
			connection: {
				ownerChannel: async () => {
					record.ownerChannelAsked += 1;
					return OWNER_CHANNEL;
				},
				ownerOperations: () => ({}),
			},
			guard: {},
			commands: { add: () => undefined },
		} as unknown as DiscordServices);
		// SAFETY: the modules use the threads' open only, which records where each opens.
		services.preset(THREADS, {
			open: async (origin: ChannelKey | undefined) => {
				record.threadOrigins.push(origin);
				return undefined;
			},
		} as unknown as DispatchThreads);
	}
	const owns =
		options.owns ?? ((channel: ChannelKey) => channel.startsWith("discord:"));
	// Only Discord's channels have a surface; any other conversation has none to report in.
	const surfaces = surfacePort(() => [
		{
			surface: "discord",
			start: async () => undefined,
			sendReply: async (channel, reply) =>
				void record.posted.push({ channel, text: reply.chunks.join("") }),
		},
	]);
	// SAFETY: setup and the preflight read only the logger, the conversations' background, targets and owners, the surfaces, the direct channels, and the services, and the queue's drain flags.
	const context = {
		logger: silentLogger(),
		queue: { closed: false, draining: false },
		conversations: {
			target: (name: string) =>
				options.ownerTarget !== false && name === PERSONAL_TARGET.name
					? PERSONAL_TARGET
					: undefined,
			owns,
			takesBackground: options.takesBackground ?? owns,
			takesSystemReports: options.takesSystemReports ?? owns,
			background: async (turn: BackgroundTurn) => {
				record.reportTurns.push(turn);
				return options.background?.(turn) ?? { status: "ran" };
			},
		},
		surfaces,
		directChannels: directChannelsPort(() => providers, surfaces),
		toolTiers: toolTiers(options.toolTiers),
	} as unknown as Omit<PluginContext, "services">;
	const contribution = await services.setUp(plugin, () =>
		plugin.setup(pluginContext(plugin, context, services.forPlugin(plugin))),
	);
	return { plugin, contribution, record, services };
}

/** What each addon plugin contributes, set up over stand-ins as far as setup reads them. */
export async function setUpAddons(): Promise<{
	memory: Contribution;
	discordAdmin: Contribution;
	skills: Contribution;
}> {
	const owner = {
		id: "1",
		name: "Owner",
		pronouns: { subject: "they", object: "them", possessive: "their" },
	} as const;
	const memory = memoryPlugin({ owner });
	const admin = discordAdminPlugin({ owner });
	// SAFETY: the tools under test read the store only when a skill tool runs.
	const store = { skills: () => [] } as unknown as SkillStore;
	const skills = skillsPlugin(
		{
			guildId: "g1",
			reposDir: "/tmp/repos",
			writtenDir: "/tmp/written",
			builtinDir: "/tmp/builtin",
		},
		async () => store,
	);
	const services = new ServiceRegistry([memory, admin, skills]);
	// SAFETY: the admin tools ask the surface for the owner's Discord only when one runs.
	services.preset(DISCORD, {
		connection: { ownerOperations: () => ({}) },
	} as unknown as DiscordServices);
	// SAFETY: setup reads only the logger, the database handle, and the services.
	const context = {
		logger: silentLogger(),
		database: () => ({}) as SQL,
	} as unknown as Omit<PluginContext, "services">;
	const setUp = (plugin: RoundtablePlugin) =>
		services.setUp(plugin, () =>
			plugin.setup(pluginContext(plugin, context, services.forPlugin(plugin))),
		);
	return {
		memory: await setUp(memory),
		discordAdmin: await setUp(admin),
		skills: await setUp(skills),
	};
}
