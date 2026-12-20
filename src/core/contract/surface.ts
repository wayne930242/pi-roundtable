import type { BlockKind, TextLang } from "pi-better-show";
import type {
	BlockTextFlavor,
	ChannelSupport,
} from "../domain/block-support.ts";
import type { OutboundReply, PostAuthor } from "../domain/conversation.ts";
import type { InterimMessage, InterimPosts } from "../domain/interim.ts";
import type { TurnProgress } from "../domain/progress.ts";
import type { RoundProgress } from "../domain/round.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import type { IdentityRef } from "../identity/principal-store.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { PromptScope, Prompts } from "../interactions/prompts.ts";
import { PluginError } from "../kernel/errors.ts";
import type {
	ManagedApprovals,
	ManagedOccasion,
} from "../plugin-api/managed-approvals.ts";
import type {
	ChannelAttachmentBytes,
	ChannelAttachmentRequest,
} from "./channel-attachment.ts";
import type {
	ChannelContext,
	ChannelContextOptions,
} from "./channel-context.ts";
import type {
	AttachmentContent,
	AttachmentRef,
	InboundMessage,
} from "./channels.ts";
import type { SurfacePolls } from "./polls.ts";

/**
 * Splits a channel key, `<surface>:<id>`, at its first colon: the surface names the chat network
 * that owns the channel, such as `discord`, and the id is that network's own, and may contain colons.
 * Throws PluginError for a key without a surface.
 */
export function parseChannelKey(key: ChannelKey): {
	surface: string;
	id: string;
} {
	const at = typeof key === "string" ? key.indexOf(":") : -1;
	if (at <= 0)
		throw new PluginError(
			`"${String(key)}" is not a channel key. A key is <surface>:<id>, such as discord:123.`,
		);
	return { surface: key.slice(0, at), id: key.slice(at + 1) };
}

/** A trusted surface supplies the registered producer and a non-secret source locator.
 * The turn runner, not the message, supplies each turn ID and any claimed occurrence. */
export interface TurnApproval {
	readonly producer: ReturnType<ManagedApprovals["register"]>;
	readonly proof: string;
	/** Only for a verified personal schedule destination. Attach locators to the existing reply. */
	readonly originalReply?: true;
	/** Re-prove this exact schedule destination before precheck and queued delivery. Required
	 * for originalReply. A failure skips that firing, never falls back to an unbound turn.
	 * Decisions and Stop still require the source's independent locked checks. */
	validateSchedule?(): Promise<boolean>;
}

export type SurfaceApprovalInput = {
	channel: ChannelKey;
	speaker: Speaker;
} & (
	| {
			kind: "agent" | "group";
			/** Only a verified contact supplies a login. The legacy speaker ID need not be one. */
			login?: Readonly<IdentityRef>;
	  }
	| {
			kind: "schedule";
			turnId: string;
			occasion: ManagedOccasion & { kind: "schedule" };
	  }
);

export interface StopOptions {
	/** Only the verified human author of a direct request; omit on background turns. */
	requesterId?: string;
	/** Stops only this run. A false result never falls back to channel stop. */
	stop?: () => boolean;
}

export type StopHandle = (() => void) & {
	progress?: (event: TurnProgress) => void;
};

/** The key of a channel on a surface; the inverse of `parseChannelKey`. */
export function channelKey(surface: string, id: string): ChannelKey {
	if (surface === "" || surface.includes(":"))
		throw new PluginError(
			`"${surface}" is not a surface name. A surface is a non-empty word without a colon, such as discord.`,
		);
	return `${surface}:${id}`;
}

/**
 * The threads a surface hosts for background dispatches (coding tasks, delegated tasks, messages
 * between agents): a place beside a channel where one dispatch posts its progress and report. A
 * thread's id is the surface's own and unique among its threads; the thread as a conversation
 * channel is `channelKey(surface, id)`.
 */
export interface SurfaceThreads {
	/**
	 * Posts the start line in `parent` and opens a thread from it. `line` gives the start line's
	 * text: called with no argument for the first post, and with the thread's `mention` once the
	 * thread exists, so a surface that can edit its post shows the link. Resolves to undefined when
	 * `parent` cannot host a thread, such as a direct message or a thread; rejects when the surface
	 * refuses. `mention` is how the thread is named in text, such as `<#id>` on Discord.
	 */
	open(
		parent: ChannelKey,
		name: string,
		line: (mention?: string) => string,
	): Promise<{ id: string; mention: string } | undefined>;
	/** Posts text in the thread. */
	post(thread: string, text: string): Promise<void>;
	/**
	 * Posts one message of at most 2000 characters and resolves to it, so it can be edited in
	 * place; without it a thread has no `interim` posts.
	 */
	send?(thread: string, text: string): Promise<InterimMessage>;
	/** Archives the thread, and locks it when the surface allows. */
	close(thread: string): Promise<void>;
}

/**
 * What a surface tells the host about messages already delivered, so the claim that owns the
 * channel hears of it (`ChannelClaim.onMessageDeleted`, `onMessageEdited`). A surface that cannot
 * tell, such as a web chat that keeps every message, never calls them.
 */
export interface SurfaceMessageEvents {
	/** A message was deleted; `space` is its server or workspace, when the surface has one. */
	deleted(channel: ChannelKey, messageId: string, space?: string): void;
	/** A message's text or attachments changed; the message is as it reads now. */
	edited(message: InboundMessage): void;
}

/**
 * One chat network the host talks through. The host ships Discord's; a plugin may contribute
 * another with `surfaces`. A surface serves the channels whose key starts with its `surface`
 * prefix, and only those reach its methods.
 */
export interface ChatSurface {
	/** The key prefix of this surface's channels, such as "discord"; unique per host. */
	readonly surface: string;
	/**
	 * What people call this surface, such as "Discord" or "the web app"; the agent prompt names it
	 * as the place a conversation is in. Absent = the key prefix.
	 */
	readonly label?: string;
	/** Explicit opt-in to delivering OutboundReply.files; absent or false refuses turn attachments. */
	readonly supportsFiles?: boolean;
	/**
	 * Serves a room for each agent and group of the agent team, `<surface>:agent.<name>` and
	 * `<surface>:group.<name>`: separate conversations from the agents' Discord channels, with
	 * their own session, held actions and group log, run by the same team. The team replies in a
	 * room through `sendReply` with `OutboundReply.author`. Absent or false = no rooms.
	 */
	readonly agentRooms?: boolean;
	/**
	 * Only the owners enter this surface's agent and group rooms: it serves them, their messages and
	 * their cards to owners alone and refuses anyone else, as the web app does. Declared, an agent's
	 * own room here is a conversation only the owners reach, which keeps the host's shell on a host
	 * with a runner. Absent or false = others may be there too, and the runner serves those rooms.
	 */
	readonly agentRoomsOwnersOnly?: boolean;
	/**
	 * Hosts dispatch threads: a background dispatch started in one of this surface's channels
	 * opens its thread here, and the thread is the conversation `<surface>:<id>`. Absent = the
	 * dispatch posts in the channel as before.
	 */
	readonly threads?: SurfaceThreads;
	/**
	 * Native polls an agent may post in this surface's channels (`poll_create`); their results come
	 * back to the agent in a turn of its own once they end. Absent = the poll tools refuse here.
	 */
	readonly polls?: SurfacePolls;
	/**
	 * What was said in the message's channel since the assistant last posted there, before the
	 * message that addressed it: public text around the message, for a claim to append to its turn
	 * with `turnAssembly`. The host reads it through `CHANNEL_CONTEXT`, which picks the surface
	 * by the message's channel key. Resolve to undefined when there is nothing new, when the
	 * surface cannot read the channel, or for a channel that is not shared (a direct message);
	 * never fail the turn over a read. Absent = this surface has no channel context.
	 */
	channelContext?(
		message: InboundMessage,
		options?: ChannelContextOptions,
	): Promise<ChannelContext | undefined>;
	/**
	 * Short English guidance on how a reply renders here, such as "no Markdown tables", which the
	 * runtime appends to the system prompt of every turn that replies on this surface, after the
	 * persona. It is model-facing text, so it is not a message-catalog string. Absent = nothing is
	 * appended; a turn whose channel has no surface gets none either.
	 */
	readonly formatting?: string;
	/**
	 * The display-block kinds this surface draws itself, such as `table` or `mermaid` (see
	 * pi-better-show). A reply reaches `sendReply` whole, with the fences of those kinds intact; a
	 * block of any other kind arrives as text, and a surface that lists none gets every block as
	 * text. Absent = none. Listing an interactive kind (`options`, `suggest`, `form`, `checklist`,
	 * `review`) also promises that the surface hands the reader's answer to the agent as a message
	 * from them, the way typing it would; a surface that cannot promise that leaves the kind out,
	 * and core tells the model that such a block written in a reply is not drawn here (see
	 * `blockNote`), which says nothing against a tool that asks the user, such as `ask_user`.
	 */
	readonly blocks?: readonly BlockKind[];
	/**
	 * How a block this surface does not draw reads as text: `discord` (Markdown with a native
	 * `diff` fence), `line` (plain text without Markdown markup), or `plain`. Absent = `discord`.
	 */
	readonly blockText?: BlockTextFlavor;
	/**
	 * The language a block this surface does not draw asks its reader to answer in, `en` or
	 * `zh-TW`. Absent = the host's locale.
	 */
	readonly lang?: TextLang;
	/**
	 * `false` = this surface's `formatting` already says what becomes of a form, option-button or
	 * checklist block it does not draw, so core adds no line about them. Absent = core adds one to
	 * the guidance of a turn when the surface does not draw every interactive kind.
	 */
	readonly blockNote?: false;
	/**
	 * What differs in one channel of this surface: its `formatting`, `blocks` or `blockText`
	 * replace the surface's for a turn that replies there, such as a host's room on a surface that
	 * draws blocks only in its own. Absent, or undefined for a channel = the surface's own.
	 */
	support?(channel: ChannelKey): ChannelSupport | undefined;
	/**
	 * Connects and delivers every incoming message; the host passes its conversation router. A
	 * message whose channel key has another prefix is logged and dropped.
	 */
	start(
		deliver: (message: InboundMessage) => void,
		events?: SurfaceMessageEvents,
	): Promise<void>;
	/** Runs when the host stops, after the services started later have stopped. */
	stop?(): Promise<void>;
	/**
	 * A person's message routing does not run because the host is shutting down: the surface may
	 * take care of it, for example leave it for the next process to answer, and tell its channel
	 * itself. True = it did, and routing posts no restart notice. Absent, false, or a rejection
	 * (logged) = routing tells the channel once to send it again.
	 */
	refuseStopping?(message: InboundMessage): Promise<boolean>;
	sendReply(channel: ChannelKey, reply: OutboundReply): Promise<void>;
	/** Shows a typing indicator until the returned function is called; absent = none shown. */
	startTyping?(channel: ChannelKey): () => void;
	/**
	 * Shows a stop control for owners and an optional trusted requester. The returned
	 * function hides it; its optional progress callback targets only this panel.
	 */
	showStop?(channel: ChannelKey, options?: StopOptions): StopHandle;
	/** Server-side opt-in for a resolved speaker. Never use message text as proof. */
	approvals?(input: SurfaceApprovalInput): TurnApproval | undefined;
	/** At the head of the queue, cancel a stored message that no longer belongs to this conversation. */
	takeMessage?(channel: ChannelKey, messageId: string): Promise<boolean>;
	/** Serialize queuing a restart with publishing and admitting an owner's new message. */
	orderFresh?<T>(channel: ChannelKey, run: () => Promise<T>): Promise<T>;
	/** Complete any interrupted reset inside the channel queue before using a conversation. */
	recoverFresh?(
		channel: ChannelKey,
		clear: () => Promise<string>,
	): Promise<void>;
	/**
	 * Seal a room's history before a restart or before reactivating an archived place. Reject to
	 * prevent the transition. The returned operation completes the marker (instead of `markFresh`)
	 * after a restart, or while a restored room is still hidden. A lost completion must be safe.
	 */
	prepareFresh?(
		channel: ChannelKey,
		reason: "restart" | "restore",
	): Promise<() => Promise<void>>;
	/**
	 * Marks in the channel, publicly, that its conversation just started over, so what a reader of
	 * the channel's history would take for the conversation's context ends there; called after the
	 * claim's `startFresh` succeeded. A rejection is logged and the restart still counts. Absent =
	 * nothing is posted.
	 */
	markFresh?(channel: ChannelKey): Promise<void>;
	/** Adds or removes the bot's reaction on a message; failures are logged, never thrown. */
	react?(channel: ChannelKey, messageId: string, emoji: string): Promise<void>;
	unreact?(
		channel: ChannelKey,
		messageId: string,
		emoji: string,
	): Promise<void>;
	/**
	 * How those the scope names approve held actions or answer ask_user in a running turn: the
	 * scope's speaker, and in a shared conversation the owners; see `Prompts` and `PromptScope`.
	 * Without a scope the prompts are the owners'. Undefined, or absent, = the action is held
	 * until a message approves it.
	 */
	prompts?(channel: ChannelKey, scope?: PromptScope): Prompts | undefined;
	/**
	 * Where a running turn posts the text it writes before its final answer: ordinary messages it
	 * may edit in place. `as` names who speaks when an agent of the team does, as `author` does in
	 * `sendReply`. Absent, or undefined, = only the final reply is posted.
	 */
	interim?(channel: ChannelKey, as?: PostAuthor): InterimPosts | undefined;
	/**
	 * The content of an attachment this surface made, such as a file the owner uploaded to a room:
	 * its bytes, or, for a file too large to hold in memory, `{ path }` of a file on the host or a
	 * stream, which the core stores without buffering the whole. A ref of a message on this
	 * surface is read here and never fetched over the network; a rejection fails that file. Absent
	 * = the refs of its messages are downloaded from their URLs.
	 */
	readAttachment?(
		channel: ChannelKey,
		ref: AttachmentRef,
	): Promise<AttachmentContent>;
	/**
	 * A file posted with a message of `channel`, by the ids its channel context's `<attachment>`
	 * line names: what `read_attachment` reads by id, always for the channel the running turn is
	 * in, never one the model names. A message of another channel is not found. Reject with an
	 * error whose `code` is a `ChannelAttachmentErrorCode`, and never name the file's address in it.
	 * Absent = files of this surface's channels are read only when attached to a turn.
	 */
	readChannelAttachment?(
		channel: ChannelKey,
		request: ChannelAttachmentRequest,
	): Promise<ChannelAttachmentBytes>;
	/**
	 * The most bytes of one attachment a turn takes from this surface, for a ref, a file, a stream
	 * or a download alike; default 25 MiB (`MAX_ATTACHMENT_BYTES`), which Discord keeps. A larger
	 * file is refused as `larger than <n> MB`; a smaller value than the default is allowed.
	 * An image over 25 MiB is still not shown to the model, and a text or PDF file over 25 MiB is
	 * not read by `read_attachment`: both stay in the conversation's store, named in the turn's
	 * `## Attachments` block, for tools that take files.
	 */
	readonly maxAttachmentBytes?: number;
	/**
	 * Shows what a running turn writes and which tools it runs, as it goes, such as a live preview
	 * in a web chat. Called between the turn's start and its reply; a rejection is logged and the
	 * turn goes on. Absent = the surface shows only the final reply.
	 */
	progress?(channel: ChannelKey, event: TurnProgress): Promise<void> | void;
	/**
	 * Shows where a group's round stands: who speaks now, who is next, who has spoken. Called when
	 * the round is planned, before and after each member's turn, on a handoff, and when it ends;
	 * each call carries the whole state. A rejection is logged and the round goes on. Absent = the
	 * surface shows no rounds, as Discord does not.
	 */
	groupRound?(channel: ChannelKey, round: RoundProgress): Promise<void> | void;
}

/**
 * Every contributed surface, chosen by the prefix of a channel's key. Calls during setup throw
 * NotLinkedError, because the surfaces are collected once every plugin is set up.
 */
export interface SurfacePort {
	/** The host's locale: the language a block that reads as text asks its reader to answer in. */
	readonly lang?: TextLang;
	/** The surface that serves the channel's prefix; undefined when none does. */
	of(channel: ChannelKey): ChatSurface | undefined;
	/** Throws PluginError naming the prefix when no surface serves it. */
	sendReply(channel: ChannelKey, reply: OutboundReply): Promise<void>;
	/** A no-op when no surface serves the channel or its surface shows none. */
	startTyping(channel: ChannelKey): () => void;
	/** A no-op when no surface serves the channel or its surface shows none. */
	showStop(channel: ChannelKey, options?: StopOptions): StopHandle;
	/** Only the surface that owns the destination may supply its producer. */
	approvals?(input: SurfaceApprovalInput): TurnApproval | undefined;
	react(channel: ChannelKey, messageId: string, emoji: string): Promise<void>;
	unreact(channel: ChannelKey, messageId: string, emoji: string): Promise<void>;
	/**
	 * The prompts in the channel for the scope's turn; undefined when its surface has none. A
	 * `Speaker`, the 0.8 form, is read as theirs in a shared conversation, with a deprecation
	 * warning, until 1.0.
	 */
	prompts(
		channel: ChannelKey,
		scope?: PromptScope | Speaker,
	): Prompts | undefined;
	/** The surfaces that serve agent rooms (`agentRooms: true`); read after link. */
	roomSurfaces(): readonly string[];
	/**
	 * Every registered surface, by name; read after link. The host's port always has it; optional
	 * so a port written before 0.27 still type-checks.
	 */
	names?(): readonly string[];
	/** The channel's interim posts, under `as` when given; undefined when its surface has none. */
	interim(channel: ChannelKey, as?: PostAuthor): InterimPosts | undefined;
	/**
	 * Shows a running turn's progress; a no-op when no surface serves the channel or its surface
	 * shows none. The host's port always has it; it is optional so a port written before 0.8 still
	 * type-checks, and a turn run over one without it shows no progress.
	 */
	progress?(channel: ChannelKey, event: TurnProgress): Promise<void>;
	/** Shows where a group's round stands; a no-op when no surface serves the channel or its surface shows none. */
	groupRound?(channel: ChannelKey, round: RoundProgress): Promise<void>;
}
