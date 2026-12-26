import type { QueuePort } from "../contract/channels.ts";
import type { SurfacePort } from "../contract/surface.ts";
import type { TurnAttachments } from "../domain/attachment.ts";
import type {
	ChannelKey,
	IntercomCard,
	PendingConfirmation,
	TurnResult,
} from "../domain/conversation.ts";
import type { AgentTurnScope, TurnRequest } from "../domain/ports.ts";
import type { TurnSelection } from "../domain/sessions.ts";
import type { TurnCause } from "../domain/turn.ts";
import type { IdentityService } from "../identity/identity-port.ts";
import type { OwnerIdentity } from "../identity/owner-identity.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { Logger } from "../kernel/log.ts";
import type { ManagedOrigin } from "../plugin-api/managed-approvals.ts";
import type { EventSink } from "../plugin-api/plugin.ts";
import type { AvatarStudio } from "../plugin-api/services.ts";
import type { ToolTiers } from "../runtime/tool-tiers.ts";
import type { AgentTurnRunner } from "./agent-ports.ts";
import type { Agent, PgAgentStore } from "./agent-store.ts";
import type { RelevanceScorer } from "./group-round.ts";
import type { HelperWork } from "./helper-work.ts";
import type { Routes } from "./routes.ts";
import type { ApprovalPlan } from "./team-approvals.ts";
import type { TeamPlaces } from "./team-places.ts";

/** Agent messages without an owner message in between (spec behavior 13). */
export const MAX_CHAIN_MESSAGES = 8;
/**
 * Messages between an agent and its own temp knights in one run, which `MAX_CHAIN_MESSAGES` does
 * not count; this higher cap only stops a parent and its temp knight writing to each other forever.
 */
export const MAX_HELPER_MESSAGES = 40;
export const BACKLOG_LIMIT = 40;

/** A run of agent messages started by one owner message, schedule, or report. */
export interface Chain {
	messages: number;
	/** Messages between an agent and its own temp knights, counted apart from `messages`. */
	helperMessages?: number;
	/** Shared budget for outbox entries of a chain with built-in jobs. */
	chainId?: string;
	/** Whoever started the run; the agents it wakes work for the same person. */
	speaker: Speaker;
	/** The initial request and every agent it wakes share the handoff's approval rules. */
	provenance?: "handoff";
	/** An opening task inherits the handoff for helper admission only, not approval. */
	helperHandoff?: true;
	/** What started the run when no person's message did; every agent it wakes acts because of it. */
	cause?: TurnCause;
	/** The id a task's history keeps the turn under; an agent it wakes elsewhere has none. */
	turnId?: string;
	/** Only this task session gets the closing question instruction, not agents it wakes. */
	followupSession?: ChannelKey;
}

export interface TeamTurnsOptions {
	/** The agent server's entry channel, where the coordinator lives; absent on a host without one. */
	entryChannel?: ChannelKey;
	/**
	 * The coordinator's name on a host without an entry channel to find it by; a function is asked
	 * each time, for a name that is only known once the plugins linked. Ignored when `entryChannel`
	 * is set.
	 */
	coordinator?: string | (() => string | undefined);
	/** Who the agents work for, as their prompts and group history name them. */
	owner: OwnerIdentity;
	store: PgAgentStore;
	/** Who alone can read a card posted in this place, if anyone. */
	privateReader?(
		scope: AgentTurnScope,
		place: ChannelKey,
	): Promise<string | undefined>;
	/** Where the agents and groups are: their keys, and who owns a key, through the host's place providers. */
	places: TeamPlaces;
	/**
	 * What the team asks of the chat surfaces beyond their places: `of` tells how a place's surface
	 * cuts text and whether it carries reply files, `progress` and `groupRound` show a turn's
	 * state in a room. Replies and interim posts go through the place providers, which post through
	 * the surfaces themselves.
	 */
	surfaces?: Pick<SurfacePort, "of" | "lang" | "progress" | "groupRound">;
	studio: Pick<AvatarStudio, "url">;
	/**
	 * The host's routing table, which says where work no person started lands. Without one the team
	 * builds the defaults, every place being what the host chose before `routing` existed.
	 */
	routes?: Routes;
	/** Set once the runtime exists, which itself needs the team's tools. */
	runtime: () => AgentTurnRunner;
	/** The tools every agent turn runs with. */
	selection: (scope: AgentTurnScope) => TurnSelection;
	/** The lowest tier that may use each tool, which also decides who may approve a held one. */
	toolTiers?: ToolTiers;
	/** The current tier for the sandbox shell, distinct from the host's shell. */
	runnerMinTier?: Speaker["tier"];
	/** Judges whether an owner message approves held actions. */
	confirmations: {
		approves(pending: PendingConfirmation, reply: string): Promise<boolean>;
	};
	scorer: Pick<RelevanceScorer, "score">;
	/** Shared with the conversation service, so each channel runs one turn at a time. */
	queue: QueuePort;
	startTyping(channel: ChannelKey): () => void;
	/** The owner's stop button for a turn in an agent's own channel, until the returned function is called. */
	showStop(channel: ChannelKey): () => void;
	logger: Logger;
	/** Called when a turn starts or ends. */
	changed(): void;
	/** Where turns and team changes are reported for the plugins' handlers. */
	events?: EventSink;
	/**
	 * The identity service, read when a kept agent message is replayed: its speaker runs again only
	 * as a principal that still exists and is enabled, at no more than its tier now. Without one, the
	 * stored speaker is kept.
	 */
	principals?: () => Pick<IdentityService, "speakerFor"> | undefined;
}

/** How a turn runs, beyond its text. */
export interface TurnExtra {
	privateReport?: boolean;
	/** One run's producer or a caller-owned task origin. Never inherited by agent messages. */
	approval?: ApprovalPlan;
	/** Task progress belongs to the initiating turn, never to a room or the shared chain. */
	taskProgress?: TurnRequest["progress"];
	attachments?: TurnAttachments;
	/** A task history writer, not a chat surface, will collect the reply files. */
	taskFiles?: boolean;
	confirmed?: PendingConfirmation;
	steerable?: boolean;
	/** A person's message started it. */
	byMessage?: boolean;
	/** The owner started it by writing, or it delivers a report, so it may ask them on cards. */
	interactive?: boolean;
	/** No person waits on the answer, so an empty one is no failure. */
	unattended?: boolean;
	/** How long the turn may work, in ms, in place of the default; a schedule's own limit. */
	timeLimitMs?: number;
}

/** The fields of `extra` that a turn request carries, left out where unset. */
export function turnFlags(extra: TurnExtra, approvalOrigin?: ManagedOrigin) {
	return {
		...(approvalOrigin ? { approvalOrigin } : {}),
		...(extra.attachments ? { attachments: extra.attachments } : {}),
		...(extra.confirmed
			? { confirmed: true, confirmedCalls: extra.confirmed.calls }
			: {}),
		...(extra.steerable ? { steerable: true } : {}),
		...(extra.byMessage ? { byMessage: true } : {}),
		...(extra.interactive ? { interactive: true } : {}),
		...(extra.privateReport ? { privateReport: true } : {}),
		...(extra.unattended ? { unattended: true } : {}),
		...(extra.timeLimitMs === undefined
			? {}
			: { timeLimitMs: extra.timeLimitMs }),
	};
}

/** What the team's message and group collaborators need of the turns that own their state. */
export interface TurnHost {
	readonly options: TeamTurnsOptions;
	/** The chain of each running turn, by session key. */
	readonly chains: ReadonlyMap<ChannelKey, Chain>;
	/** Runs one agent turn and posts its reply under the agent's name; never rejects. */
	turn(
		agent: Agent,
		scope: AgentTurnScope,
		postTo: ChannelKey,
		text: string,
		chain: Chain,
		extra?: TurnExtra,
	): Promise<TurnResult>;
	post(
		channel: ChannelKey,
		as: Agent,
		body: {
			thinking?: string;
			chunks: string[];
			threadId?: string;
			intercom?: IntercomCard;
		},
	): Promise<boolean>;
	/** The messages that carry an agent's text to the channel, cut for the surface that serves it. */
	chunks(channel: ChannelKey, text: string): string[];
	/** The agent's latest row. */
	current(agent: Agent): Agent;
	/** Only calls the speaker may approve can wake a seat or go to the judge. */
	forApproval(
		speaker: Speaker,
		pending: PendingConfirmation,
	): PendingConfirmation | undefined;
	turnChannel(scope: AgentTurnScope): ChannelKey;
	/** The routing table. */
	readonly routes: Routes;
	/** What keeps a temp knight working; a turn or a message to one brackets itself with it. */
	readonly helpers: Pick<HelperWork, "begin" | "end">;
}
