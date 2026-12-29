import type { TransactionSQL } from "bun";
import type { TurnAttachments } from "../domain/attachment.ts";
import type {
	ChannelKey,
	PendingConfirmation,
	TranscriptEntry,
	TurnResult,
} from "../domain/conversation.ts";
import type { ThinkingSetting } from "../domain/models.ts";
import type { TurnRequest } from "../domain/ports.ts";
import type { AgentTurnScope } from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { PromptScope, Prompts } from "../interactions/prompts.ts";
import type { Logger } from "../kernel/log.ts";
import type { ManagedApprovals } from "../plugin-api/managed-approvals.ts";
import type { HostEnv, LinkedSessions } from "../plugin-api/plugin.ts";
import type { ToolTiers } from "../runtime/tool-tiers.ts";
import type {
	ChannelAttachmentBytes,
	ChannelAttachmentRequest,
} from "./channel-attachment.ts";
import type { Judge } from "./providers.ts";

/** A conversation's context use after its latest turn. */
export interface ContextUse {
	/** Null right after a compaction, until the next model response. */
	tokens: number | null;
	contextWindow: number;
}

/** A part of a conversation between two restarts. */
export interface EndedStretch {
	/** The start; what began at it belongs to the stretch. */
	from: Date;
	/** The restart that ended it; absent for the last one of a conversation that is closed. */
	until?: Date;
	/** The ids of its messages, as the turns were given them. */
	messages: readonly string[];
}

/**
 * Runs the conversations of the agent server, and of every claim that runs turns through
 * `context.turns`: one persistent conversation per channel key (an agent's conversation has the
 * key of its `AgentTurnScope.session`), its turns, its held actions, and its history. A plugin
 * replaces the whole runtime by filling the `runtime` provider slot; the default runs Pi.
 */
export interface AgentRuntime {
	/** Exact approvals are independent of the legacy text-judge batch. */
	readonly managedApprovals?: ManagedApprovals;
	/** Status only, including staged holds. Pass the ledger lock's transaction for the final check. */
	hasHeldActions?(
		conversation: ChannelKey,
		tx?: TransactionSQL,
	): Promise<boolean>;
	/**
	 * Runs one turn and returns how it ended. A turn that cannot run is `{ ok: false }`; a throw is
	 * settled into a failed result by the caller.
	 */
	runTurn(request: TurnRequest): Promise<TurnResult>;
	/**
	 * Adds the message to the conversation's running turn when that turn is steerable and holds no
	 * actions; false when the message must wait for its own turn.
	 */
	steer(
		conversation: ChannelKey,
		text: string,
		attachments: TurnAttachments,
		/** The message's author; a turn another speaker started takes no steering from them. */
		speakerId?: string,
	): Promise<boolean>;
	/** Aborts the conversation's running turn and drops what was steered into it; false when none runs. */
	stop(conversation: ChannelKey): boolean;
	/** Archives a conversation and drops its held actions; called between turns. */
	startFresh(conversation: ChannelKey): Promise<void>;
	/** Like `startFresh`, but removes the conversation and every archive of it for good; called between turns. */
	deleteConversation(conversation: ChannelKey): Promise<void>;
	/**
	 * Removes for good what one ended stretch of a conversation left in the runtime: its archived
	 * transcripts, and the files the turns on the named messages used. What the conversation
	 * continues now stays. Safe to repeat. Absent on a runtime that cannot tell its archives apart.
	 */
	discardEnded?(conversation: ChannelKey, ended: EndedStretch): Promise<void>;
	/**
	 * The conversation's held actions known in memory: those of a turn run since startup, and those
	 * `heldActions` or `recentTranscript` restored from the store for it. After a restart, ask one of
	 * those first.
	 */
	pendingConfirmation(
		conversation: ChannelKey,
	): PendingConfirmation | undefined;
	/**
	 * The conversation's held actions, restored from the store after a restart, so that
	 * `pendingConfirmation` knows them too, as `recentTranscript` does. Expired ones count as none.
	 */
	heldActions(
		conversation: ChannelKey,
	): Promise<PendingConfirmation | undefined>;
	/** Set `fullReplies` when a surface needs whole assistant messages rather than previews. */
	recentTranscript(
		conversation: ChannelKey,
		limit: number,
		options?: { fullReplies?: boolean },
	): Promise<TranscriptEntry[]>;
	/** Undefined when unknown; the team status shows no context bar for the conversation then. */
	contextUsage?(conversation: ChannelKey): ContextUse | undefined;
	/** Runs after every plugin's preflight, before anything starts; a throw stops the boot. */
	preflight?(): Promise<void>;
	/** Runs when the host stops the agent server's runtime service. */
	dispose?(): Promise<void> | void;
}

/** A skill file a session loads; only its name and description enter the prompt. */
export interface LoadedSkill {
	name: string;
	description: string;
	file: string;
}

/** The agent server's per-agent settings, which a runtime reads when it runs an agent's turn. */
export interface AgentSessions {
	/** The shell's working directory, shared by every agent; writes outside it are held. */
	workDir: string;
	/**
	 * The host's scratch dir: the agents' shell runs with TMPDIR pointing to it, and writes and
	 * removals inside it run without a hold, like the workspace's.
	 */
	scratchDir?: string;
	/**
	 * The skills the agent carries, read at the start of every run; a change rebuilds its
	 * sessions, keeping their history.
	 */
	skills(name: string): readonly LoadedSkill[];
	/** The agent's model (`<provider>/<id>`) and thinking setting, read at the start of every run. */
	modelOf(name: string): { model: string; thinking: ThinkingSetting };
	/** The channel the scope's turns run in: the group's for a seat in one, else the agent's own. */
	turnChannel(scope: AgentTurnScope): ChannelKey;
	/**
	 * The home whose workspace the scope's turns use when the runner serves them: a temp knight's
	 * origin's, so it shares its parent's files as it shares the workspace on the host; left out,
	 * the scope's own home.
	 */
	runnerHome?(scope: AgentTurnScope): ChannelKey;
	/**
	 * Whether only the owners reach the agent's conversation, such as its room on the web app, so
	 * its turns keep the host's shell and files on a host with a runner, as the owner's own
	 * conversations do. Left out, none is: every agent conversation the runner may serve, it serves.
	 */
	ownersOnly?(scope: AgentTurnScope): boolean;
	/**
	 * Whose turns in an agent's conversation load memory: `"everyone"` (the default) lets each
	 * speaker read their own, `"owners"` only the owners, so a speaker below the owner tier gets no
	 * memory in their prompt and no memory tools, and their turn never carries private memory into
	 * the conversation's history.
	 */
	memory?: "everyone" | "owners";
}

/** Where a runtime keeps each conversation's held actions, so they survive a restart. */
export interface HeldActionStore {
	/** The held actions stored for the conversation, if any. */
	load(conversation: ChannelKey): Promise<PendingConfirmation | undefined>;
	/** Stores the conversation's held actions; `undefined` clears them. */
	save(
		conversation: ChannelKey,
		held: PendingConfirmation | undefined,
	): Promise<void>;
}

/** What the host's runtime plugin hands a runtime provider when it builds the runtime. */
export interface RuntimeDeps {
	logger: Logger;
	/** The host's locale and time zone. */
	env: HostEnv;
	/** Who the conversations serve. */
	owner: { id: string; name: string };
	/**
	 * The linked session parts: hold rules, packages, session tools, and personas. Read once the
	 * host has linked them, from the preflight on; calling it during the factory throws.
	 */
	sessions(): LinkedSessions;
	/** What each tool needs; plugin tools are added when the host links, so ask at use time. */
	toolTiers: ToolTiers;
	/**
	 * The approval and question prompts in a conversation for a turn's scope, made with
	 * `promptScope(speaker, visibility)`, from its chat surface; undefined when the surface has
	 * none, and the action then waits for a message that approves it. A `Speaker`, the 0.8 form,
	 * is read as theirs in a shared conversation, with a deprecation warning, until 1.0.
	 */
	prompts(
		conversation: ChannelKey,
		scope?: PromptScope | Speaker,
	): Prompts | undefined;
	/**
	 * The formatting guidance of the chat surface that serves a channel, as `ChatSurface.formatting`
	 * says; undefined when none serves it or it gives none. A runtime that builds its own system
	 * prompt appends it after the persona, for the channel a turn replies in. Optional so a host
	 * that predates 0.17 still type-checks.
	 */
	formatting?(channel: ChannelKey): string | undefined;
	/**
	 * Reads a file posted in a channel by its ids, through the chat surface that serves it
	 * (`ChatSurface.readChannelAttachment`); undefined when that surface cannot. A runtime that
	 * offers `read_attachment` by id passes it the channel its running turn is in, never one the
	 * model names.
	 */
	channelAttachment?(
		channel: ChannelKey,
		request: ChannelAttachmentRequest,
	): Promise<ChannelAttachmentBytes> | undefined;
	/**
	 * The agent server's per-agent settings, for agent turns. The runtime is built before the agent
	 * server, so read this when a turn runs, not in the factory; it stays undefined on a host without
	 * the agent server, where no agent turn runs.
	 */
	readonly agents?: AgentSessions;
	/** Where held actions persist across restarts. */
	confirmations: HeldActionStore;
	/** The host's judge, resolved from the `judge` slot. */
	judge: Judge;
}

/** Builds the runtime, once, when the host's runtime plugin sets up. */
export type RuntimeFactory = (deps: RuntimeDeps) => AgentRuntime;
