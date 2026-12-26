import type { ResolvedHelpers } from "../config/helpers.ts";
import type { RoomLayoutService } from "../contract/room-layout.ts";
import type { AgentRuntime } from "../contract/runtime.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { ThinkingSetting } from "../domain/models.ts";
import type { ToolSelection } from "../domain/sessions.ts";
import type { ConversationModes } from "../modes/conversation-modes.ts";
import type { FormerChannelOps } from "../plugin-api/agent-ops.ts";
import type { HelperKind } from "../plugin-api/helper-kind.ts";
import type { AgentTools, PromptSection } from "../plugin-api/plugin.ts";
import type { AvatarStudio, SkillRegistry } from "../plugin-api/services.ts";
import type { AgentModels } from "./agent-ports.ts";
import type { AgentGroup, AgentSeed } from "./agent-store.ts";
import type { TeamTurns, TeamTurnsOptions } from "./team-turns.ts";

export interface AgentTeamOptions
	extends Omit<TeamTurnsOptions, "selection" | "changed"> {
	/** Task turns use the same runtime for scoped stop and history as for the team's turns. */
	runtime: () => ReturnType<TeamTurnsOptions["runtime"]> &
		Pick<AgentRuntime, "stop" | "recentTranscript">;
	/** The agent server's speaker policy also covers task conversations. */
	speakers?: "everyone" | "owners";
	/**
	 * The team's id: the agent guild of the host, or `LOCAL_TEAM_ID` on a host without one. It
	 * scopes the rows the team keeps.
	 */
	teamId: string;
	/** The first team, read and inserted once on start; an agent already stored is never overwritten. */
	seeds: () => readonly AgentSeed[];
	/** Sections the plugins add to every agent turn's system prompt, read before each run. */
	promptSections?: () => readonly PromptSection[];
	/** "chat-only": agent turns carry no shell or file tools, and the prompt says so; default "full". */
	agentTools?: AgentTools;
	/** Whether a full-tools host's agents run their shell and file tools in the runner, as the prompt then says. */
	runner?: boolean;
	/** The tools plugins defined for agents, read before each agent turn. */
	pluginTools?: () => readonly string[];
	/** Those of `pluginTools` a temp knight's turns leave out. */
	pluginWithheldFromHelpers?: () => readonly string[];
	/**
	 * Agents are composed characters, rendered by `render`. `canDraw: false` marks a host without
	 * an image provider, which is not told about generate_image; a studio that leaves it out has one.
	 */
	studio: Pick<AvatarStudio, "url" | "render" | "draw" | "edit"> &
		Partial<Pick<AvatarStudio, "canDraw">>;
	/**
	 * Render every active agent that has a character again when the team starts, and set the
	 * picture of those whose hash changed; default false. Runs in the background after the agents
	 * are dressed.
	 */
	refreshAvatars?: boolean;
	/** Read before each turn. Only a verified fixed entry's own room supplies a name. */
	pluginSelection: (fixedEntry?: string) => ToolSelection;
	models: AgentModels;
	schedules: {
		forChannel(channel: ChannelKey): Promise<{ id: number }[]>;
		remove(id: number, channel?: ChannelKey): Promise<unknown>;
	};
	/** The shell's shared working directory. */
	workDir: string;
	/** The host account the agents' shell and file tools run as. */
	shellUser: string;
	/** The scratch dir the agents' shell writes temporary files to. */
	scratchDir?: string;
	/**
	 * The prompt every persona shares, the assistant's included; each agent's starts with it. A
	 * function is read before each turn, so an edit of the text applies from the next one.
	 */
	sharedPrompt: string | (() => string);
	/** The shared prompt for speakers other than the owner, when `sharedPrompt` speaks to the owner. */
	guestPrompt?: string | (() => string);
	/** The skill registry: what each agent carries. Absent when the skills addon is off. */
	skills?: SkillRegistry;
	/** The conversation modes, read when an agent is created with long-running on; none, none is set. */
	modes?: () => ConversationModes | undefined;
	/**
	 * The temp knights' limits; `false` leaves `helper_create` and `helper_end` out. Without it the
	 * defaults apply.
	 */
	helpers?: ResolvedHelpers | false;
	/** Linked after the plugins' setup, just like seeds. */
	helperKinds?: () => readonly HelperKind[];
	/** The app's room groups, read at each call; absent or undefined, the tools refuse a room group. */
	rooms?: () => RoomLayoutService | undefined;
	/**
	 * @deprecated What the team's own `arrange` and `read` run, read at each call: the side of the
	 * surface whose tools took their place. Absent or undefined, the two refuse. Removed in 1.0.
	 */
	formerChannelOps?: () => FormerChannelOps | undefined;
}

/** What the team's collaborators share: its options, its turns, and its change signal. */
export interface TeamContext {
	readonly options: AgentTeamOptions;
	readonly turns: TeamTurns;
	/** Called when a turn starts or ends and when an agent or group changes. */
	changed(): void;
	/** The model and thinking setting of an agent's next run. */
	modelOf(name: string): { model: string; thinking: ThinkingSetting };
	/** Writes a group's members and host into the topic of its places, without waiting on the surface. */
	retitle(group: AgentGroup): void;
	/** Archives temp knights, closing their threads; says which were archived. */
	archiveHelpers(names: readonly string[]): Promise<string[]>;
}
