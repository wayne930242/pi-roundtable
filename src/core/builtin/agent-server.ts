import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { SQL } from "bun";
import { agentClaim } from "../agents/agent-claim.ts";
import { PgAgentStore } from "../agents/agent-store.ts";
import { AgentServerTeam } from "../agents/agent-team.ts";
import { AGENT_TOOLS } from "../agents/agent-tools.ts";
import { FileAvatarStudio } from "../agents/avatar-studio.ts";
import { RelevanceScorer } from "../agents/group-round.ts";
import { modeOrigins } from "../agents/helper-modes.ts";
import {
	ownersOnlyConversation,
	runnerHomeOf,
} from "../agents/helper-workspace.ts";
import { Routes } from "../agents/routes.ts";
import { TeamPlaces } from "../agents/team-places.ts";
import { ownerAttachmentDir } from "../attachments/attachment-dir.ts";
import { ROOM_LAYOUT } from "../contract/room-layout.ts";
import type { AgentSessions } from "../contract/runtime.ts";
import { channelKey } from "../contract/surface.ts";
import { LEGACY_CHANNEL_SURFACE } from "../db/legacy-channels.ts";
import { moveTeam } from "../db/team-move.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import { ConfigError } from "../domain/errors.ts";
import { AUTO_THINKING, formatModelRef } from "../domain/models.ts";
import type { SessionTool } from "../domain/sessions.ts";
import type { Tier } from "../identity/speakers.ts";
import { ConfirmationJudge } from "../judging/confirmation-judge.ts";
import type { Logger } from "../kernel/log.ts";
import { errorInbox } from "../modules/background/inbox-delivery.ts";
import {
	AGENT_SERVER_PLUGIN,
	AGENT_TEAM_SERVICE,
} from "../plugin-api/agent-server-ids.ts";
import type { PluginContext, RoundtablePlugin } from "../plugin-api/plugin.ts";
import {
	AGENTS,
	BACKGROUND_TURNS,
	CHANNEL_CONTEXT,
	CONVERSATIONS,
	IDENTITY,
	MODES,
	PROMPTS,
	RUNTIME,
	SCHEDULES,
	SKILLS,
} from "../plugin-api/services.ts";
import { agentPromptExtension } from "../runtime/extensions/agent-prompt.ts";
import { soleOwner } from "../runtime/sole-owner.ts";
import { approvalSeat } from "./approval-seat.ts";
import { archiveSources } from "./archive-sources.ts";
import { endedRooms } from "./ended-rooms.ts";
import { agentOnly } from "./session-tool.ts";
import { lockWorkSource, workSources } from "./work-sources.ts";

export {
	type AgentServerOptions,
	LOCAL_TEAM_ID,
} from "./agent-server-options.ts";

import {
	type AgentServerOptions,
	LOCAL_TEAM_ID,
} from "./agent-server-options.ts";

export {
	AGENT_SERVER_PLUGIN,
	AGENT_TEAM_SERVICE,
} from "../plugin-api/agent-server-ids.ts";

/** The agent tools and the agent's own prompt, which only agent sessions load. */
export function agentSessionTools(
	team: Pick<AgentServerTeam, "extension" | "systemPrompt">,
	logger: Logger,
): SessionTool[] {
	return [
		agentOnly("agent-tools", (scope) => team.extension(scope)),
		agentOnly("agent-prompt", (scope) =>
			agentPromptExtension(() => team.systemPrompt(scope), logger, scope.name),
		),
	];
}

/** What every speaker may do with agents; admins create and edit them. */
const AGENT_TIERS: Readonly<Record<string, Tier>> = {
	...Object.fromEntries(AGENT_TOOLS.map((tool) => [tool, "admin" as const])),
	agent_list: "member",
	agent_get: "member",
	message_agent: "member",
	// A knight may make temp knights for whoever is talking to it; the limits hold the cost.
	helper_create: "member",
	helper_end: "member",
	helper_preset_set: "member",
	helper_preset_list: "member",
	helper_preset_delete: "member",
};

/** The tables the agent server keeps: its agents and groups. */
export interface AgentServerStores {
	agents: PgAgentStore;
}

/** Attaches the agent server's stores over the host's migrated pool. */
async function attachStores(
	sql: SQL,
	teamId: string,
): Promise<AgentServerStores> {
	return { agents: await PgAgentStore.attach(sql, teamId) };
}

/**
 * The agent server: the team with its channels and dashboard, run on the runtime plugin's runtime,
 * which it hands its per-agent settings. The skills the agents carry come from the skills addon
 * when it is on. It claims the agent channels, starts the team in the background, and hands what
 * it built to the plugins after it. On a host without Discord the team has no channels or
 * dashboard: its agents live in the rooms of the surfaces that host them, and the host refuses to
 * start when no surface does.
 */
export function agentServerPlugin(
	options: AgentServerOptions,
	/** Opens the stores; a test hands stand-ins, so the plugin can be set up without a database. */
	openStores: (
		context: Pick<PluginContext, "database">,
		teamId: string,
	) => Promise<AgentServerStores> = (context, teamId) =>
		attachStores(context.database(), teamId),
): RoundtablePlugin {
	if (options.entryChannelId !== undefined && options.coordinator !== undefined)
		throw new ConfigError(
			"the agent server: entryChannelId and coordinator both name the coordinator. Set the entry channel with Discord, the coordinator without it.",
		);
	const teamId = options.teamId ?? options.guildId ?? LOCAL_TEAM_ID;
	// The spaces the team's stored places live in; the deprecated `guildId` is the legacy channels' one.
	const spaces = [
		...(options.placeSpaces ?? []),
		...(options.guildId === undefined ||
		options.placeSpaces?.some((s) => s.surface === LEGACY_CHANNEL_SURFACE)
			? []
			: [{ surface: LEGACY_CHANNEL_SURFACE, space: options.guildId }]),
	];
	const legacySpace = spaces.find(
		(s) => s.surface === LEGACY_CHANNEL_SURFACE,
	)?.space;
	/** Set once the plugin has set up; the preflight reads it after every plugin linked. */
	let hostsRooms: (() => boolean) | undefined;
	let servesSpaces:
		| (() => { surface: string; space: string } | undefined)
		| undefined;
	let linkRoutes: (() => void) | undefined;
	return {
		name: AGENT_SERVER_PLUGIN,
		// The agent server's own tables; the host runs them before any setup, in this order. The
		// held actions' table is the runtime plugin's.
		migrations: [
			...PgAgentStore.migrations(teamId),
			// After the agents' tables, and the prompts', skills' and conversations' before it.
			moveTeam({
				from: options.formerTeamIds ?? [],
				to: teamId,
				...(legacySpace === undefined
					? { clearChannels: true }
					: { discordGuild: legacySpace }),
				// Every surface's places follow their space: kept in it, dropped elsewhere. The legacy
				// channels' follow their columns, and with no space all of a moved row's go.
				places: [
					...(legacySpace === undefined
						? [{ surface: LEGACY_CHANNEL_SURFACE }]
						: []),
					...spaces.map(({ surface, space }) => ({ surface, keep: space })),
				],
			}),
			// After the move, so the rows it brought in with their channel ids get their places at this boot.
			PgAgentStore.placesConvergence(teamId),
		],
		provides: [AGENTS],
		requires: [RUNTIME],
		// A team with no Discord channels is reached through rooms only; without a surface that
		// hosts them its agents could never be spoken to.
		preflight: () => {
			if (hostsRooms && !hostsRooms())
				throw new ConfigError(
					"the agents need a surface that hosts their rooms, such as pi-roundtable-web, and none is installed. Without Discord channels there is nowhere to talk to them; add a plugin whose chat surface declares agentRooms: true, or configure discord with its guild.",
				);
			// Places the team makes but no provider reads would leave its agents unanswered.
			const unserved = servesSpaces?.();
			if (unserved)
				throw new ConfigError(
					unserved.surface === LEGACY_CHANNEL_SURFACE
						? `the agent guild ${unserved.space} has Discord channels for the agents, but no plugin contributes the place provider of the "${unserved.surface}" surface, so the team cannot read them. A plugin that replaces DISCORD must contribute Discord's side of the agent guild, the place provider with its tools and dashboard: spread discordAgentGuild(context, { guild, connection }) from pi-roundtable/discord into what its setup returns.`
						: `the team has places in the ${unserved.surface} space ${unserved.space}, but no plugin contributes the place provider of the "${unserved.surface}" surface, so the team cannot read them. Add the plugin that brings that surface's places.`,
				);
			// The surfaces the rules name exist only once every plugin has registered its own.
			linkRoutes?.();
		},
		setup: async (context) => {
			const schedules = context.services.get(SCHEDULES);
			const { logger, providers, surfaces } = context;
			// A host with no space for stored places has its agents in rooms only.
			if (spaces.length === 0)
				hostsRooms = () => surfaces.roomSurfaces().length > 0;
			else
				servesSpaces = () =>
					spaces.find(
						({ surface }) => context.places.of(surface) === undefined,
					);
			const studio = new FileAvatarStudio({
				dir: join(options.dataDir, "avatars"),
				skins: context.env.characterSkins,
				...(options.avatarUrl ? { publicUrl: options.avatarUrl } : {}),
				referencePath: options.avatarReference,
				...(options.avatarNeutral
					? {
							neutralPath: options.avatarNeutral,
							onReferenceFailed: (code: string) =>
								logger.warn(
									{ code },
									"the configured avatar could not be used; the neutral avatar is used instead",
								),
						}
					: {}),
				// Without an image provider the studio makes each agent a picture from its name.
				...(providers.filled.has("images") ? { draw: providers.images } : {}),
			});
			await studio.init();
			// Absent when the skills addon is off: the agents then carry none.
			const skills = context.services.find(SKILLS);
			const { agents: store } = await openStores(context, teamId);
			// A temp knight's conversations follow the modes of the one that made it.
			// Where the agents are, through the place providers the host links once every plugin is set up.
			const places = new TeamPlaces(store, store.places, context.places);
			const entries = new Set<string>();
			store.readPlacesWith(
				places,
				(name) =>
					entries.has(name) ||
					(entries.size > 0 && built.coordinator() === name),
			);
			context.services.find(MODES)?.trackOrigins(modeOrigins(store, places));
			const running = context.services.get(RUNTIME);
			const judge = providers.judge;
			const confirmations = new ConfirmationJudge({
				judge,
				threshold: options.judgeThreshold,
				assistant: options.assistant,
				logger,
			});
			// The owner edits the two prompts in the app when the prompts plugin is there; the text from the files is their default.
			const documents = context.services.find(PROMPTS);
			const shared = documents?.register({
				id: "shared",
				label: "Shared prompt",
				description:
					"The base every agent's prompt starts with, the main assistant's included.",
				default: options.prompts.shared,
			});
			const guest =
				documents && options.prompts.guest
					? documents.register({
							id: "guest",
							label: "Guest prompt",
							description:
								"Used instead of the shared prompt when the person speaking is not the owner.",
							default: options.prompts.guest,
						})
					: undefined;
			const sharedPrompt = shared ? () => shared.text() : undefined;
			const guestPrompt = guest ? () => guest.text() : undefined;
			const routes = new Routes({
				routing: options.routing,
				store,
				places,
				latest: (agent) => store.conversations.latest(agent),
				logger,
			});
			// The surfaces the rules name are registered by the time every plugin has set up.
			linkRoutes = () => {
				routes.validate({ names: surfaces.names?.() ?? [] });
				// All seed plugins are linked. A stored room never opts in by its mere existence.
				for (const seed of context.sessions().seeds)
					if (seed.fixedEntry === true) entries.add(seed.name);
			};
			const built: AgentServerTeam = new AgentServerTeam({
				...(options.speakers ? { speakers: options.speakers } : {}),
				routes,
				places,
				teamId,
				...(options.entryChannelId !== undefined
					? {
							entryChannel: channelKey(
								LEGACY_CHANNEL_SURFACE,
								options.entryChannelId,
							),
						}
					: {
							// Without an entry channel a place provider names, the coordinator is the named agent, else the first seed.
							coordinator: () =>
								options.coordinator ?? context.sessions().seeds[0]?.name,
						}),
				seeds: () => context.sessions().seeds,
				helperKinds: () => context.sessions().helperKinds ?? [],
				privateReader: async (scope, place) => {
					if (scope.session !== place || !surfaces.of(place)) return;
					const record = await context.services.find(CONVERSATIONS)?.get(place);
					if (record?.visibility === "private") return record.principalId;
					// Agent sessions are shared even on a surface whose only readers are owners.
					if (ownersOnlyConversation(store, places, surfaces, scope))
						return soleOwner(context.services.find(IDENTITY), logger);
				},
				promptSections: () => context.sessions().prompt,
				agentTools: context.env.agentTools,
				...(context.env.runner
					? { runner: true, runnerMinTier: context.env.runner.minTier }
					: {}),
				pluginTools: () => context.sessions().agentTools,
				pluginWithheldFromHelpers: () =>
					context.sessions().agentToolsWithheldFromHelpers ?? [],
				pluginSelection: (fixedEntry) => {
					const linked = context.sessions();
					return fixedEntry !== undefined && linked.fixedEntrySelection
						? linked.fixedEntrySelection(fixedEntry)
						: linked.agentSelection();
				},
				events: context.events,
				owner: options.owner,
				toolTiers: context.toolTiers,
				shellUser: options.shellUser,
				...(options.scratchDir ? { scratchDir: options.scratchDir } : {}),
				store,
				studio,
				...(options.refreshAvatars ? { refreshAvatars: true } : {}),
				runtime: () => running,
				confirmations,
				scorer: new RelevanceScorer(judge, logger, options.owner),
				models: {
					defaults: {
						model: formatModelRef(options.model),
						thinking: AUTO_THINKING,
					},
					// The snapshot is filled in the background at startup; a form must open within 3 s.
					usable: async () => {
						const snapshot = options.modelRuntime.getAvailableSnapshot();
						const models =
							snapshot.length > 0
								? snapshot
								: await options.modelRuntime.getAvailable();
						return models.map((model) => `${model.provider}/${model.id}`);
					},
				},
				schedules,
				queue: context.queue,
				surfaces,
				startTyping: (channel) => surfaces.startTyping(channel),
				showStop: (channel) => surfaces.showStop(channel),
				workDir: options.workDir,
				sharedPrompt: sharedPrompt ?? options.prompts.shared,
				...((guestPrompt ?? options.prompts.guest)
					? { guestPrompt: guestPrompt ?? options.prompts.guest }
					: {}),
				...(skills ? { skills } : {}),
				modes: () => context.services.find(MODES),
				rooms: () => context.services.find(ROOM_LAYOUT),
				formerChannelOps: () => options.formerChannelOps?.(context),
				...(options.helpers !== undefined ? { helpers: options.helpers } : {}),
				principals: () => context.services.find(IDENTITY),
				logger,
			});
			// The deprecated `AgentTeam.discordGuild`, the agent guild: kept for plugins that read it
			// until 1.0, though the team itself knows no guild but through its place providers.
			Object.defineProperty(built, "discordGuild", {
				value: legacySpace,
				enumerable: true,
			});
			const agentSessions: AgentSessions = {
				workDir: options.workDir,
				...(options.scratchDir
					? { scratchDir: ensureScratchDir(options.scratchDir) }
					: {}),
				modelOf: (name) => built.modelOf(name),
				skills: (name) => built.skillsOf(name),
				turnChannel: (scope) => built.turnChannel(scope),
				runnerHome: (scope) => runnerHomeOf(store, places, scope),
				ownersOnly: (scope) =>
					ownersOnlyConversation(store, places, surfaces, scope),
				...(options.memory ? { memory: options.memory } : {}),
			};
			options.agents?.bind(agentSessions);
			const ended = endedRooms(
				{ runtime: running },
				store,
				places,
				context.queue,
				teamId,
			);
			context.services.provide(AGENTS, {
				team: built,
				directory: store,
				archiveSources: archiveSources(() => context.database(), teamId),
				workSources: workSources(() => context.database(), teamId),
				lockWorkSource: lockWorkSource(teamId),
				approvalSeat: approvalSeat(built, store, places),
				...(ended && { endedRooms: ended }),
				runtime: running,
				approvals: confirmations,
				avatars: studio,
				routes,
				workspace: {
					workDir: options.workDir,
					...(agentSessions.scratchDir
						? { scratchDir: agentSessions.scratchDir }
						: {}),
				},
			});
			const attachmentDir = (channel: ChannelKey) =>
				ownerAttachmentDir(options.dataDir, channel);
			const connectErrorReporter = () =>
				options.errorReporter?.connect({
					channelOf: (name) =>
						store.agent(name)?.status === "active"
							? routes.primary(name)
							: undefined,
					...errorInbox(
						surfaces,
						context.services.get(BACKGROUND_TURNS),
						logger,
					),
				});
			return {
				services: [
					{
						name: AGENT_TEAM_SERVICE,
						stop: () => built.stop(),
						busy: () => built.busy(),
						// The error reporter connects whether or not the team started, since it reports the failure.
						startInBackground: async () => {
							try {
								await built.start();
							} finally {
								connectErrorReporter();
							}
						},
					},
				],
				channels: [
					agentClaim({
						owner: options.owner,
						spaceOf: (channel) => places.spaceOf(channel),
						...(options.speakers ? { speakers: options.speakers } : {}),
						team: built,
						runtime: running,
						surface: context.surfaces,
						integrationChannel: (origin) => {
							const agent = places.agentOf(origin);
							return agent
								? routes.of(agent.name, "integration", origin)
								: origin;
						},
						attachmentDir,
						...(options.attachmentDownload
							? { attachmentDownload: options.attachmentDownload }
							: {}),
						logger,
						// Read from the surface that holds the message's channel, when one reads context.
						channelContext: async (message, read) =>
							context.services.find(CHANNEL_CONTEXT)?.read(message, read),
					}),
				],
				// The pictures are public on a listener only where a public address reaches it.
				http:
					options.avatarListener && options.avatarUrl
						? [studio.route(options.avatarListener)]
						: [],
				sessionTools: agentSessionTools(built, logger),
				toolTiers: AGENT_TIERS,
			};
		},
	};
}

/**
 * Creates the scratch dir for the service user alone. A shared temp dir lets anyone create the
 * path first, so a symlink or a dir the service user does not own is refused.
 */
export function ensureScratchDir(dir: string): string {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const stat = lstatSync(dir);
	if (!stat.isDirectory() || stat.uid !== process.getuid?.())
		throw new ConfigError(
			`the scratch dir ${dir} is not a directory of this service's user. Remove it or set scratchDir to another path.`,
		);
	chmodSync(dir, 0o700);
	return dir;
}
