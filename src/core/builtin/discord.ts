import { rmSync } from "node:fs";
import { join } from "node:path";
import { ENTRY_CHANNEL_WITHOUT_GUILD } from "../config/agent-team.ts";
import type { PeerBotsConfig } from "../config/peer-bots.ts";
import type {
	ChannelContext,
	ChannelContextOptions,
} from "../contract/channel-context.ts";
import { type ServiceKey, serviceKey } from "../contract/services.ts";
import { discordAgentGuild } from "../discord/agent-guild.ts";
import { discordChannelOps, discordTeamReads } from "../discord/agent-tools.ts";
import {
	ATTACHMENT_READ_LIMIT_BYTES,
	ATTACHMENT_READ_MAX_BYTES,
	type AttachmentBytes,
	type AttachmentReadRequest,
	discordAttachmentSource,
	readAttachment,
	validReadCap,
} from "../discord/attachment-read.ts";
import { CardCopies } from "../discord/card-copies.ts";
import { type CatchUpOptions, catchUpSettings } from "../discord/catch-up.ts";
import { PgInboundJournal } from "../discord/catch-up-journal.ts";
import { catchUpWiring } from "../discord/catch-up-service.ts";
import { ChannelContextReader } from "../discord/channel-context.ts";
import { CommandCollection } from "../discord/command-collection.ts";
import type { DiscordConnection } from "../discord/connection.ts";
import { discordDirectChannel } from "../discord/direct-channel.ts";
import { DiscordOwners } from "../discord/discord-owners.ts";
import { DiscordSurface } from "../discord/discord-surface.ts";
import type {
	CommandGuard,
	CommandRegistrar,
} from "../discord/interaction-module.ts";
import { intercomButtonModule } from "../discord/intercom-cards.ts";
import {
	OwnerScheduleCards,
	type OwnerScheduleOptions,
	type OwnerSchedules,
} from "../discord/managed-cards.ts";
import { OwnerCards } from "../discord/owner-cards.ts";
import { commandGuard, ownerRootCommand } from "../discord/owner-command.ts";
import type { DiscordPoster } from "../discord/poster/poster.ts";
import { restOf, restPoster } from "../discord/poster/rest-poster.ts";
import { stopButtonModule } from "../discord/stop-button.ts";
import type { DiscordVoice } from "../discord/voice/voice.ts";
import { discordVoiceGateway } from "../discord/voice/voice-discord.ts";
import { voiceService } from "../discord/voice/voice-service.ts";
import type { InboundMessage } from "../domain/conversation.ts";
import { ConfigError } from "../domain/errors.ts";
import type { FormerChannelOps } from "../plugin-api/agent-ops.ts";
import type { PluginContext, RoundtablePlugin } from "../plugin-api/plugin.ts";
import { AGENTS, IDENTITY, THREADS } from "../plugin-api/services.ts";
import { PeerBots } from "../routing/peer-bots.ts";
import type { DispatchThreads } from "../threads/dispatch-threads.ts";

/** The Discord connection and what stands on it, as plugins use it. Provided by the Discord plugin. */
export interface DiscordServices {
	connection: DiscordConnection;
	/** Opt in during setup, then contribute the returned service on the owner claim's plugin. */
	ownerSchedules?(options: OwnerScheduleOptions): OwnerSchedules;
	/** Adds a plugin's slash commands and components; during setup only. */
	commands: CommandRegistrar;
	/** Who may use the owner's commands: every owner, by their Discord identity. */
	guard: CommandGuard;
	/** The threads that carry background reports. */
	threads: DispatchThreads;
	/**
	 * Discord's REST API for a plugin's own posts, over the Discord plugin's own client and its rate
	 * limits: webhook posts under names the plugin chooses, the bot's own messages and cards, pins,
	 * direct messages, threads and channels. Usable from a service's `start` on; a call never pings
	 * anyone it does not name. See `DiscordPoster`.
	 */
	poster: DiscordPoster;
	/**
	 * What was said in a server channel since the assistant last posted there, before `message`:
	 * for a claim that answers it, to give `turnAssembly` as its context reader. Call it
	 * once per answered message, inside the turn's `run`: the messages it returns, and `message`,
	 * are remembered per channel and not returned again. Undefined in a direct message, on another
	 * surface, when the host's `discord.channelContext` is `false`, when nothing new was said, and
	 * when Discord cannot be read (logged). Never rejects. `options` override the host's for this call.
	 */
	channelContext(
		message: InboundMessage,
		options?: ChannelContextOptions,
	): Promise<ChannelContext | undefined>;
	/**
	 * One file of a message, its bytes read from Discord now: the message is fetched again in the
	 * channel the caller names, so the download address is Discord's own and fresh, never one a
	 * caller or a model gives; the file is found by its id (`AttachmentRef.id`, or an `<attachment>`
	 * line's `id` and `message` in channel context). At most the host's
	 * `discord.attachmentRead.maxBytes` (default 10 MiB) is read, or less when `maxBytes` asks.
	 * Nothing is parsed, stored or logged. Rejects with an `AttachmentReadError` whose `code` is
	 * `not-found`, `too-large`, `gone`, `unavailable`, or `invalid` for a `maxBytes` that is not a
	 * positive whole number. Which channels a plugin reads is its own
	 * call: pass the channel of the conversation the file was posted in, not one a model names.
	 */
	readAttachment(request: AttachmentReadRequest): Promise<AttachmentBytes>;
	/**
	 * Discord voice: joining a guild's voice channel, muted, to hear each speaker apart. There only
	 * when the host's `discord.voice` is on; a join before the connection is ready answers
	 * `unavailable`. See `DiscordVoice`.
	 */
	voice?: DiscordVoice;
}

/** The Discord connection, provided by the Discord plugin. */
export const DISCORD: ServiceKey<DiscordServices> =
	serviceKey<DiscordServices>("roundtable.discord");

/**
 * Discord's side of the deprecated `AgentOps.arrange` and `AgentOps.read`, for the agent server:
 * what the two channel tools run, over the agent guild's channels of whichever plugin provides
 * `DISCORD`. Undefined on a host without one. Removed in 1.0.
 */
export function discordFormerChannelOps(
	guild: string,
): (
	context: Pick<PluginContext, "services" | "logger">,
) => FormerChannelOps | undefined {
	return ({ services, logger }) => {
		const connection = services.find(DISCORD)?.connection;
		return (
			connection &&
			discordChannelOps({
				channels: connection.agentChannels(guild),
				directory: () => {
					const server = services.find(AGENTS);
					return server && discordTeamReads(server);
				},
				logger,
			})
		);
	};
}

export interface DiscordOptions {
	token: string;
	/**
	 * The primary owner's Discord user id: an owner always, and the one the admin tools act as.
	 * Every other owner the identity service knows uses the owner's commands and cards too.
	 */
	ownerId: string;
	/** How the primary owner is named in audit-log reasons and refusals. */
	ownerName: string;
	dataDir: string;
	/** The name of the root slash command, without the slash. */
	rootCommand: string;
	/** The agent guild (`discord.guild`): when given, the plugin contributes Discord's side of it (`discordAgentGuild`): the place provider of the agent team's channels and threads, their tools, and the dashboard message. */
	agentGuild?: string;
	/**
	 * The channel the coordinator lives in (`discord.entryChannel`): the agent in it is the
	 * coordinator. Needs `agentGuild`; the agent server's `coordinator` names it without one.
	 */
	entryChannel?: string;
	/** Text appended as it is to the refusal a non-owner gets, such as a pointer to the commands anyone may use. */
	refusalHint?: string;
	/** The host's channel context settings; `false` turns it off. Default: on, with the defaults. */
	channelContext?: ChannelContextOptions | false;
	/** The host's peer bots (`discord.peerBots`): channel context cuts their messages at `peerMessageChars`. Default none. */
	peerBots?: PeerBotsConfig;
	/** The divider posted in a server channel when its conversation starts over; `false` posts none. Default: a short English divider. */
	freshMarker?: string | false;
	/**
	 * Asks Discord for the privileged Server Members intent and reports each member that joins as
	 * the `memberJoined` event. Needs the intent switched on under Bot in the Developer Portal, or
	 * the connection is refused. Default: off.
	 */
	memberEvents?: boolean;
	/**
	 * Asks Discord for the Guild Voice States intent (not privileged) and provides `DISCORD.voice`,
	 * with which a plugin joins a voice channel and hears each speaker. The voice packages are
	 * loaded as the host starts, and only then. Default: off.
	 */
	voice?: boolean;
	/**
	 * The most bytes `DISCORD.readAttachment` reads of one file: a whole number from 1 to
	 * 100 MiB, else `discordPlugin` throws a `ConfigError`; default
	 * `ATTACHMENT_READ_MAX_BYTES`, 10 MiB.
	 */
	attachmentRead?: { maxBytes?: number };
	/** What the model is told about how replies render in Discord; `false` tells it nothing. Default: Markdown renders, except tables. */
	formatting?: string | false;
	/**
	 * How long a turn waits on its owner card before it goes on without the answer, leaving the
	 * card open; a later answer starts a new turn. Default `CARD_GRACE_MS`, two minutes.
	 */
	cardGraceMs?: number;
	/**
	 * How the texts behind approval cards' copy buttons are kept: the newest `keep` (default 100)
	 * for `keepDays` (default 30), in `card-copies.json` under `dataDir`, so the buttons work after
	 * a restart. `false` keeps them in memory only, with the same limits: they are gone when the
	 * process restarts and the button then says so. The whole texts behind the agents' message
	 * cards follow the same choice and `keepDays`, the newest 300, in `intercom-texts.json`.
	 */
	cardCopies?: { keepDays?: number; keep?: number } | false;
	/**
	 * Answers, once the connection is ready again, the messages addressed to the bot (a person's
	 * mention, reply to the bot, or direct message) that came while the host was down, as the
	 * gateway does not deliver them: those of the last `windowMinutes` (default 10) the bot did not
	 * answer, the newest `maxMessages` (default 20), oldest first, each marked
	 * `InboundMessage.caughtUp`. Each addressed message is recorded in the database before routing
	 * hears it, so none is answered twice. Needs the host's database. Default: off.
	 */
	catchUp?: CatchUpOptions;
}

/** How many agent message cards keep their whole text for the open button, the newest. */
const INTERCOM_KEEP = 300;

/**
 * The Discord connection and what stands on it: the owner's cards, the command guard, and the
 * threads that carry background reports. It contributes the Discord surface, collects the
 * plugins' slash commands while they set up, and composes them under the root command in its
 * preflight, so a clash fails before any service starts.
 */
export function discordPlugin(options: DiscordOptions): RoundtablePlugin {
	if (options.entryChannel !== undefined && options.agentGuild === undefined)
		throw new ConfigError(ENTRY_CHANNEL_WITHOUT_GUILD);
	const readCap = options.attachmentRead?.maxBytes;
	if (readCap !== undefined && !validReadCap(readCap))
		throw new ConfigError(
			`discord.attachmentRead.maxBytes must be a whole number from 1 to ${ATTACHMENT_READ_LIMIT_BYTES}`,
		);
	const catchUpWith = options.catchUp && catchUpSettings(options.catchUp);
	const collection = new CommandCollection();
	let surface: DiscordSurface | undefined;
	let scheduled: OwnerScheduleCards | undefined;
	return {
		name: "discord",
		provides: [DISCORD],
		...(catchUpWith ? { migrations: PgInboundJournal.migrations } : {}),
		preflight: () => {
			scheduled?.preflight();
			// The host has applied its environment by now, so the description is in its language.
			surface?.setCommands(
				collection.compose(ownerRootCommand(options.rootCommand)),
			);
		},
		setup: async (host) => {
			const { conversations, services, logger, events, dashboard, database } =
				host;
			const identity = services.find(IDENTITY);
			// What came in, recorded only when catch-up is on, so it answers nothing twice.
			const journal = catchUpWith
				? PgInboundJournal.attach(database())
				: undefined;
			// The journal's gate and the catch-up service, over the surface's client once it connects.
			const caughtUp =
				journal && catchUpWith
					? catchUpWiring({
							journal,
							settings: catchUpWith,
							logger,
							client: () => connected.client(),
							deliver: (message) => {
								void conversations.handle(message);
							},
						})
					: undefined;
			// A host that keeps no copy texts on disk drops what an earlier run left.
			if (options.cardCopies === false)
				for (const name of ["card-copies.json", "intercom-texts.json"]) {
					const file = join(options.dataDir, name);
					rmSync(file, { force: true });
					rmSync(`${file}.tmp`, { force: true });
				}
			// The whole texts behind the agents' message cards, kept as the copy texts are.
			const intercomTexts = new CardCopies({
				...(options.cardCopies === false
					? {}
					: { path: join(options.dataDir, "intercom-texts.json") }),
				keep: INTERCOM_KEEP,
				...(options.cardCopies
					? { keepDays: options.cardCopies.keepDays }
					: {}),
				logger,
				what: "agent message texts",
			});
			// The surface exists by the time a turn posts a card.
			const cards: OwnerCards = new OwnerCards({
				ownerId: options.ownerId,
				// Who may answer a card besides the primary owner, by the identity service.
				...(identity ? { identity } : {}),
				channel: (channelId) => connected.cardChannel(channelId),
				logger,
				...(options.cardGraceMs === undefined
					? {}
					: { graceMs: options.cardGraceMs }),
				resume: (turn) => connected.resume(turn),
				copies: {
					...(options.cardCopies === false
						? {}
						: { path: join(options.dataDir, "card-copies.json") }),
					...(options.cardCopies || {}),
				},
			});
			const connected = new DiscordSurface({
				token: options.token,
				ownerId: options.ownerId,
				ownerName: options.ownerName,
				prompts: (channel, scope) => cards.prompts(channel, scope),
				intercomTexts,
				// Built below, once the surface can read messages; called only after setup.
				channelContext: (message, given) => context.of(message, given),
				...(readCap === undefined ? {} : { attachmentReadMaxBytes: readCap }),
				logger,
				...(options.freshMarker === undefined
					? {}
					: { freshMarker: options.freshMarker }),
				...(options.formatting === undefined
					? {}
					: { formatting: options.formatting }),
				...(options.memberEvents ? { memberEvents: true } : {}),
				...(options.voice ? { voice: true } : {}),
				...(caughtUp
					? {
							inboundGate: caughtUp.gate,
							refuseStopping: caughtUp.refused,
						}
					: {}),
			});
			surface = connected;
			// Voice sessions over the same client; nothing of the voice packages is loaded before its service starts.
			const voice = options.voice
				? voiceService({
						gateway: discordVoiceGateway(connected.client(), { logger }),
						logger,
					})
				: undefined;
			// Joins come only with the Server Members intent, which `memberEvents` asks for.
			if (options.memberEvents)
				connected.onMemberJoined((event) => events.memberJoined?.(event));
			// Every owner may use the owner's commands, by the identity service; the primary owner always.
			const guard = commandGuard({
				ownerId: options.ownerId,
				...(identity ? { identity } : {}),
				root: options.rootCommand,
				logger,
				...(options.refusalHint === undefined
					? {}
					: { refusalHint: options.refusalHint }),
			});
			// The host's dispatch threads, which reach Discord's through its surface.
			const threads = services.get(THREADS);
			// The cards answer the interactions of held actions, and core posts the stop button, so
			// core answers both; they come first, as they always have.
			collection.registrar.add({ module: cards });
			collection.registrar.add({
				module: stopButtonModule({
					guard,
					conversations,
					panels: connected.panels,
				}),
			});
			collection.registrar.add({ module: intercomButtonModule(intercomTexts) });
			// Marks the owners in channel context: the primary owner, and every other owner's Discord identities.
			const owners = new DiscordOwners({
				ownerId: options.ownerId,
				...(identity ? { identity } : {}),
				logger,
			});
			const peers = options.peerBots
				? new PeerBots(options.peerBots, "discord", "discord.peerBots")
				: undefined;
			const context = new ChannelContextReader({
				read: (channelId, before, limit) =>
					connected.messagesBefore(channelId, before, limit),
				starter: (channelId) => connected.threadStarter(channelId),
				owners: () => owners.ids(),
				...(peers
					? {
							peer: (authorId: string, message: InboundMessage) =>
								peers.listsBot(authorId, message),
						}
					: {}),
				settings: options.channelContext ?? {},
				logger,
			});
			services.provide(DISCORD, {
				connection: connected,
				...(identity
					? {
							ownerSchedules: (requested: OwnerScheduleOptions) => {
								if (scheduled)
									throw new ConfigError(
										"Owner schedules require one Discord owner claim and identity service",
									);
								const cards = new OwnerScheduleCards(
									{
										ownerId: options.ownerId,
										identity,
										connection: connected,
										guard,
										context: host,
									},
									requested,
								);
								collection.registrar.add({ module: cards.replies });
								connected.approvals = cards.approvals;
								connected.scheduledReplies = cards.replies;
								scheduled = cards;
								return cards;
							},
						}
					: {}),
				commands: collection.registrar,
				guard,
				threads,
				// Built over the client's REST queue and sends nothing until a plugin calls it.
				poster: restPoster(restOf(connected.rest())),
				channelContext: (message, given) =>
					connected.channelContext(message, given),
				readAttachment: (request) =>
					readAttachment(discordAttachmentSource(connected.client()), request, {
						maxBytes:
							options.attachmentRead?.maxBytes ?? ATTACHMENT_READ_MAX_BYTES,
					}),
				...(voice
					? {
							voice: {
								join: (target, given) => voice.join(target, given),
								session: (guildId) => voice.session(guildId),
							},
						}
					: {}),
			});
			// Discord's side of the agent guild: the team's channels and threads as its places, their tools, and the dashboard message.
			const agentGuild = options.agentGuild
				? discordAgentGuild(
						{ services, logger, dashboard },
						{
							guild: options.agentGuild,
							connection: connected,
							client: connected.client(),
							...(options.entryChannel === undefined
								? {}
								: { entryChannel: options.entryChannel }),
						},
					)
				: undefined;
			return {
				// The host starts the surface first; it registers the composed commands as it connects.
				surfaces: [connected],
				places: agentGuild?.places ?? [],
				tools: agentGuild?.tools ?? [],
				// A person's Discord direct messages, through a Discord identity of theirs.
				directChannels: [
					discordDirectChannel({
						directChannel: (userId) => connected.directChannel(userId),
						sendDirect: (userId, text) => connected.sendDirect(userId, text),
						...(identity ? { identity } : {}),
						ownerId: options.ownerId,
					}),
				],
				...(agentGuild ? { events: agentGuild.events } : {}),
				services: [
					...(agentGuild?.services ?? []),
					// The copy texts of the last cards are on disk before the host exits.
					{
						name: "card-copies",
						start: () => {
							cards.startCopies();
							intercomTexts.start();
						},
						stop: async () => {
							await cards.stopCopies();
							await intercomTexts.stop();
						},
					},
					...(caughtUp ? [caughtUp.service] : []),
					// Fails the start when the voice packages cannot be loaded; ends every session as the host stops.
					...(voice
						? [
								{
									name: "discord-voice",
									start: () => voice.start(),
									stop: () => voice.stop(),
								},
							]
						: []),
				],
			};
		},
	};
}
