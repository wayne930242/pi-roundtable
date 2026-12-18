import type { ChannelKey } from "../domain/sessions.ts";
import type { Locale } from "../i18n/index.ts";
import type { ActorFacts } from "../identity/actor-facts.ts";
import type { Speaker, Tier } from "../identity/speakers.ts";

/** A file attached to a chat message, as the surface reports it; nothing is downloaded yet. */
export interface AttachmentRef {
	url: string;
	name: string;
	/** MIME type when the surface knows it. */
	contentType?: string;
	size: number;
	/** The surface's id of the file, such as Discord's attachment id, when it has one. */
	id?: string;
	/**
	 * The message that carries the file, in the message's channel, when the surface reports it:
	 * the message itself, the one it replies to, or for a forward the forwarding message. With
	 * `id`, `DISCORD.readAttachment` reads a Discord file's bytes.
	 */
	messageId?: string;
	/** The title the uploader gave it, when the surface carries one (Discord's `title`). */
	title?: string;
	/** The description the uploader gave it, such as its alt text (Discord's `description`). */
	description?: string;
}

/**
 * A file on the host's disk that a surface hands the core in place of its bytes, such as an upload
 * the surface stored. The core copies it into the conversation's attachment store as a stream and
 * leaves the original where it is.
 */
export interface AttachmentFile {
	/** Absolute path of a regular file the surface owns; a relative path, a symlink or another kind of file is refused with `EINVAL`. */
	path: string;
}

/**
 * What a surface hands the core for an attachment it made: the bytes, or, for a file too large to
 * hold in memory, a file on disk or a stream the core stores as it comes. A file or stream is
 * held to the surface's `maxAttachmentBytes`, and never buffered whole.
 */
export type AttachmentContent =
	| Uint8Array
	| AttachmentFile
	| ReadableStream<Uint8Array>;

/** The facts a surface reports about one incoming message; it never decides who may talk. */
export interface InboundMessage {
	channel: ChannelKey;
	/** Unique per surface; keeps the files of different messages apart. */
	messageId: string;
	/**
	 * Who wrote it, as the surface reports them: the router resolves them to `speaker` through the
	 * identity service. A surface that leaves it out has it read from `authorId`, `authorName`, and
	 * `authorRoleIds` under its own name as the provider, with a `deprecated` warning; that goes
	 * away in 1.0.
	 */
	actor?: ActorFacts;
	/**
	 * Who the author is, with their principal and tier, as the router resolved them before any
	 * claim admits the message: undefined when the access rules serve no one by them, and for a bot
	 * the host does not list as a peer (`peerBot`) and for an integration, which are not resolved.
	 * A listed peer bot is resolved too, so a claim that checks only `speaker` answers it; use
	 * `answersAuthor` to tell a person from a peer. A peer is served by the access rules through its
	 * identity and `everyone`, never through its server roles. Only the router sets it; a surface's
	 * own value is dropped. A claim that serves only people the host serves answers only when it is
	 * set.
	 */
	speaker?: Speaker;
	/** The id the surface knows the author by; who they are to the host is `speaker`. */
	authorId: string;
	/** How the author appears in the channel, for example a server nickname. */
	authorName: string;
	authorIsBot: boolean;
	/**
	 * Set by the router when a bot wrote the message and the host lists that bot as a peer
	 * (`discord.peerBots`) for this channel, with its rounds not used up. Such a message is
	 * resolved to a `speaker` like a person's, and a claim that answers people may answer it too;
	 * a claim that answers a peer should still ask for a mention or a reply to the bot. Only the
	 * router sets it; a surface's own value is dropped.
	 */
	peerBot?: true;
	/** The roles the author holds in the message's space; absent in direct messages. */
	authorRoleIds?: readonly string[];
	/**
	 * The server or workspace the channel belongs to, in the surface's own ids; absent in a
	 * direct conversation.
	 */
	space?: string;
	isDirect: boolean;
	/**
	 * Set when the message was written in a thread (on Discord a thread of a text channel or a post
	 * of a forum); absent in a channel and in a direct conversation. `parentId` is the thread's
	 * parent channel and `parentKind` what it is: a post of a forum has `"forum"`, so a claim that
	 * answers in a thread by starting one does not start another inside it. `"other"` is any parent
	 * that is neither a text channel nor a forum, and also a parent the surface could not read.
	 */
	thread?: { parentId: string; parentKind: "text" | "forum" | "other" };
	/**
	 * Set when an integration posted the message, such as a Discord webhook; its name is
	 * `authorName`. `own` says the integration is one the assistant posts through itself, such as an
	 * agent's voice.
	 */
	integration?: { id: string; own: boolean };
	mentionsBot: boolean;
	/**
	 * Every user the message mentions, the bot among them, in the surface's ids; absent when the
	 * surface does not report them. The router reads it for `peerBots` entries that yield.
	 */
	mentionedUserIds?: readonly string[];
	/** The message replies to one of the bot's messages. */
	repliesToBot: boolean;
	/** Message text with the bot mention removed. */
	text: string;
	attachments: AttachmentRef[];
	/** The message this one replies to, as far as the surface can read it. */
	reference?: {
		text: string;
		attachments: AttachmentRef[];
		/**
		 * The channel the referenced message is in, when the surface reports it; Discord does. Compare
		 * it with `channel` to tell a reply within the conversation (such as to a forum post's starter)
		 * from one to a message of another channel.
		 */
		channel?: ChannelKey;
		/** The surface's id of the referenced message's author, when the surface reports it. */
		authorId?: string;
		/** The name a webhook posted the referenced message under, such as an agent's. */
		webhookName?: string;
	};
	/**
	 * Set when the surface delivers the message late, after the host restarted, because it came
	 * while no process was listening (Discord's `discord.catchUp`). It is routed like any other; a
	 * claim may say the answer is late, such as that the assistant just restarted.
	 */
	caughtUp?: true;
	/** The message the author forwarded with this one; its attachments are in `attachments`. */
	forwarded?: {
		text: string;
		/** The channel the message was forwarded from. */
		source: ChannelKey;
		/** A link to the original message. */
		url: string;
	};
}

export { QUEUED_MARK, STEERED_MARK } from "../domain/conversation.ts";

/** A message waiting in a channel's queue for its own turn (`ConversationPort.queued`). */
export interface QueuedMessage {
	/** The surface's id of the message, as `InboundMessage.messageId`. */
	messageId: string;
	/** The principal of the person who wrote it; absent when the router resolved none. */
	principalId?: string;
	/** What its turn will use: the text as last edited. */
	text: string;
	/** Epoch milliseconds when it was queued. */
	queuedAt: number;
}

/** Who asks to change a queued message; only its author may. */
export interface QueuedBy {
	principalId: string;
}

/**
 * What cancelling or editing a queued message came to. `unknown`: none is queued under that id,
 * such as one whose turn has started, been cancelled, or been steered into the running turn.
 * `forbidden`: it is queued, but not by that principal. `refused` (edit only): the claim would no
 * longer take the message with the new text.
 */
export type QueuedChange = "done" | "unknown" | "forbidden" | "refused";

/** How a turn nobody wrote in the channel ended. */
export type ScheduledOutcome =
	| { status: "ran" }
	| { status: "failed"; error: string }
	| { status: "skipped"; reason: string };

/**
 * Whose turn a schedule or a delegated task asks for, contributed by the plugin whose claim
 * answers it. The target also sets the limits of what may be scheduled or delegated for it, so a
 * channel open to many people can be held tighter than the owner's own.
 */
export interface BackgroundTarget {
	/** Stored on schedules and delegated jobs; unique across plugins, as a persona's kind is. */
	name: string;
	/** How lists such as `/<root> schedule` name it, in the host's locale. */
	label(locale: Locale): string;
	/**
	 * Limits of the schedules made for it; absent, nothing may be scheduled for it. `perPrincipal`,
	 * when set, holds each person to that many of its schedules across all their conversations.
	 */
	schedules?: {
		perChannel: number;
		perPrincipal?: number;
		promptChars: number;
		aheadDays: number;
	};
	/**
	 * Limits of the delegated tasks reporting to it; absent, nothing may be delegated to it.
	 * `maxRunningPerPrincipal`, when set, holds each person to that many running at once across
	 * all their conversations.
	 */
	delegation?: { maxRunning: number; maxRunningPerPrincipal?: number };
}

/** A turn nobody wrote in the channel: a schedule's, or a report of work done elsewhere. */
export interface BackgroundTurn {
	channel: ChannelKey;
	/**
	 * The name of the `BackgroundTarget` the turn is for. The router skips a turn whose target no
	 * plugin contributes, and a claim skips one it does not serve.
	 */
	target: string;
	/**
	 * Whom the turn is for: the principal who set up the work, and the id and name they are shown
	 * by, such as the identity they spoke as. The system principal is the host's alone.
	 */
	author: { principalId: string; id: string; name: string };
	/**
	 * The tier the turn asks to run at, its creator's when they set it up. It runs at that tier or
	 * the principal's own now, whichever is lower.
	 */
	tier: Tier;
	turnId: string;
	text: string;
	/** A person's inbox request. Pass this on to the runtime: the room's yolo mode does not apply. */
	provenance?: "handoff";
	/** It delivers a report or a handoff the owner is waiting for, so it may ask them on cards. */
	report?: boolean;
	/**
	 * How long the turn may work, in ms, in place of the runtime's default time limit: a
	 * schedule's own. The runtime holds it under the long-running cap. Absent = the default.
	 */
	timeLimitMs?: number;
	/**
	 * Who the turn runs as, set by the router alone once it checked the author: their principal
	 * exists and is not disabled, and the tier is capped at theirs. A claim runs the turn as this
	 * speaker; one the caller sets is replaced.
	 */
	speaker?: Speaker;
}

/** Who a background turn runs as, once checked; or why it may not run now. */
export type BackgroundRunsAs = { speaker: Speaker } | { skipped: string };

/**
 * Whose conversation a channel holds, as the claim that owns it names it when `startFresh` says
 * whose it was: any string, such as "owner" or "study". The host reads none of them, so a plugin
 * narrows the kinds of its own claims itself.
 */
export type ConversationKind = string;

/** What a claim does with a message in a channel it owns. */
export type Admission =
	| {
			kind: "turn";
			/**
			 * When the channel is busy: whether the message is marked, and first offered to the
			 * running turn with `steer`, which says whether the turn took it.
			 */
			busy?: {
				steer?(): Promise<boolean>;
				react(emoji: string): Promise<void>;
				unreact(emoji: string): Promise<void>;
			};
			/** The turn, run in the channel's queue. */
			run(): Promise<void>;
			/**
			 * Called instead of `run` when the router drops the message the claim admitted, because
			 * its author, once recorded, was not who they were when admitted, or because it was
			 * cancelled or replaced by an edit while it waited; frees what the claim holds for it.
			 */
			dropped?(): void;
			/** The log line when the turn throws. */
			failure: string;
	  }
	| {
			kind: "background";
			turn: BackgroundTurn;
			/** Called when the turn did not run. */
			unanswered(outcome: ScheduledOutcome): void;
	  };

/**
 * One plugin's channels. The router asks the claims by descending priority, then registration
 * order, and the first that owns a channel decides everything there: a message it does not
 * admit is dropped, never passed to a lower claim. Each operation runs inside the channel's
 * queue, so none of them queues itself.
 */
export interface ChannelClaim {
	name: string;
	priority: number;
	/** Whether the claim owns the channel; `space` is the message's space, when routing one. */
	owns(channel: ChannelKey, space?: string): boolean;
	/** What to do with a message in an owned channel; undefined drops it. */
	admit(message: InboundMessage): Admission | undefined;
	/** Opt in to guarded turns. Recheck before judging input; await accept once, just before delivery. */
	admitGuarded?(
		message: InboundMessage,
		check: () => Promise<void>,
		accept: () => Promise<void>,
	): Admission | undefined;
	/** A background turn in an owned channel; a claim without one skips them. */
	background?(turn: BackgroundTurn): Promise<ScheduledOutcome>;
	/**
	 * Why `background` would skip the turn for its checked speaker, without running it; undefined
	 * when it would not. The router asks it in `runsAs`, so work that must not happen for a turn
	 * the claim will skip, such as a schedule's precheck, does not start. It decides from the turn
	 * and its speaker alone, and its reasons are the ones `background` skips with.
	 */
	backgroundRefusal?(
		turn: BackgroundTurn & { speaker: Speaker },
	): string | undefined;
	/**
	 * A message in an owned channel was deleted, as its surface reports it (Discord does; a
	 * surface that cannot tell never does). It carries only the id, and also arrives for the
	 * assistant's own messages, since the surface cannot tell whose an uncached message was: a
	 * claim ignores an id it does not know. Delivered as it comes, not inside the channel's queue,
	 * so it is not held up behind a running turn; a throw or rejection is logged and isolated.
	 */
	onMessageDeleted?(
		channel: ChannelKey,
		messageId: string,
	): Promise<void> | void;
	/**
	 * A message in an owned channel was edited, as it reads now. The assistant's own edits are
	 * never reported, as its own messages never reach `admit`; an edit that changes neither the
	 * text, the embeds nor the attachments, such as a pin, is not either. The message carries no
	 * `speaker` and no `peerBot`, since an edit is never admitted and resolves nobody, and the
	 * router applies no peer rule to it. Delivered like `onMessageDeleted`.
	 */
	onMessageEdited?(message: InboundMessage): Promise<void> | void;
	/** Starts the channel's conversation over, saying whose it was. */
	startFresh(channel: ChannelKey): Promise<string>;
	/**
	 * Stops the channel's running turn; true when one was running. The router asks only the claim
	 * that owns the channel, and a claim without `stop` has nothing to stop there, except at the
	 * drain limit of a shutdown, when the host stops its turn with the runtime's `stop`.
	 */
	stop?(channel: ChannelKey): boolean;
	/** Removes the channel's conversation for good; a claim without one refuses. */
	deleteConversation?(channel: ChannelKey): Promise<void>;
	/** Reports of work started in an owned channel stay in it instead of opening a thread. */
	postsInPlace?: boolean;
	/**
	 * Whether the claim's `background` answers the host's own turns (`SYSTEM_PRINCIPAL`), such as
	 * `ops.conversation`'s error reports, in its conversations; true when left out. A claim whose
	 * conversations are each private to the person who opened them, such as the web chat's, says
	 * false, and a host whose `ops.conversation` names one of them does not start.
	 */
	takesSystemReports?: boolean;
}

/** The conversations of every claimed channel, through the channel queue. */
export interface ConversationPort {
	/** Never rejects; resolves when the message's turn is done or dropped. */
	handle(message: InboundMessage): Promise<void>;
	/** Queue a scoped owner's turn without steering. Refuse failed checks or unsupported claims;
	 * never fall back to handle. `accept` stores and returns the surface id. The result is acceptance, not completion. */
	handleGuarded?(
		message: InboundMessage,
		delivery: {
			principalId: string;
			check(): Promise<void>;
			accept(): Promise<string>;
			/** Called once after the last claim check, before the turn proceeds. Errors are isolated; no waiting or retry. */
			onAccepted?(): void | Promise<void>;
		},
	): Promise<boolean>;
	/**
	 * Runs a turn nobody wrote, as its author's principal at the lower of its tier and theirs; it
	 * is skipped, with the reason, when the principal is unknown, disabled, holds no tier, or was
	 * last seen too long ago (`access.backgroundStaleDays`), or when the turn names no principal or
	 * tier. Never rejects.
	 */
	background(turn: BackgroundTurn): Promise<ScheduledOutcome>;
	/**
	 * Who a background turn would run as now, checked as `background` checks it, without running
	 * it: for work that must not happen for an author who may not run the turn, or one the channel's
	 * claim would skip for that speaker (an agent server that answers owners only), such as a
	 * schedule's precheck. Throws when the identity service cannot tell.
	 */
	runsAs(turn: BackgroundTurn): Promise<BackgroundRunsAs>;
	/** A contributed background target, read when used; undefined when no plugin contributes it. */
	target(name: string): BackgroundTarget | undefined;
	/** Waits for the channel's running turn, then starts its conversation over; says whose it was. */
	startFresh(channel: ChannelKey): Promise<string>;
	/** `busy` while a turn runs or waits in the channel. */
	deleteConversation(channel: ChannelKey): Promise<"deleted" | "busy">;
	/** Stops the channel's running turn; false when none runs. */
	stop(channel: ChannelKey): boolean;
	/** Whether reports of work started in the channel stay in it, by its owner's policy. */
	postsInPlace(channel: ChannelKey): boolean;
	/** Whether a claim owns the channel, so its messages and background turns reach a conversation. */
	owns(channel: ChannelKey): boolean;
	/** Whether the claim that owns the channel runs background turns there; false when none owns it. */
	takesBackground(channel: ChannelKey): boolean;
	/** Whether the claim that owns the channel takes the host's own turns; false when none owns it. */
	takesSystemReports(channel: ChannelKey): boolean;
	/**
	 * Tells the claim that owns the channel a message was deleted (`ChannelClaim.onMessageDeleted`);
	 * never rejects. Optional so a port written before 0.27 still type-checks; the host's has it.
	 */
	messageDeleted?(
		channel: ChannelKey,
		messageId: string,
		space?: string,
	): Promise<void>;
	/** Tells the claim that owns the channel a message was edited (`ChannelClaim.onMessageEdited`); never rejects. */
	messageEdited?(message: InboundMessage): Promise<void>;
	/**
	 * The messages waiting in the channel for their own turn, oldest first: a message sent during
	 * a turn that the running turn did not take (`QUEUED_MARK`). One that started, was steered
	 * into the running turn, or was cancelled is not listed. Optional so a port written before 0.28
	 * still type-checks; the host's has it.
	 */
	queued?(channel: ChannelKey): readonly QueuedMessage[];
	/**
	 * Cancels a queued message so its turn never starts, for its author only. `unknown` once the
	 * turn has started, so a caller can tell the person it is too late. The surface is told only
	 * through the message's `QUEUED_MARK` being removed.
	 */
	cancelQueued?(
		channel: ChannelKey,
		messageId: string,
		by: QueuedBy,
	): QueuedChange;
	/**
	 * Replaces the text a queued message's turn will use, for its author only: the claim that
	 * admitted the message admits it again with the new text, and the turn runs on that. The
	 * surface's own copy of the message is the caller's to change.
	 */
	editQueued?(
		channel: ChannelKey,
		messageId: string,
		by: QueuedBy,
		text: string,
	): QueuedChange;
}

/**
 * Which inbound messages an observer hears. Every field narrows; an empty filter hears every
 * message in a channel some claim owns, in a server or workspace, never in a direct conversation
 * and never in the rooms of a surface that hosts agent rooms (`agentRooms`), which are one
 * person's or one team's. A filter that names that surface in `surface` hears them.
 */
export interface ObserveFilter {
	/**
	 * Only this surface's channels, by its key prefix, such as "discord". Naming a surface that
	 * hosts agent rooms is how an observer opts in to hearing those rooms; without it they are
	 * left out.
	 */
	surface?: string;
	/** Only this server or workspace, in the surface's own id. */
	space?: string;
	/** Only these channels. */
	channels?: readonly ChannelKey[];
	/**
	 * Also hear direct conversations. Off by default: a direct message is private to its two
	 * sides, and an observer that sees it must be one the people there would expect.
	 */
	includeDirect?: boolean;
}

/** Hears a message; a return is not read, and a throw or rejection is logged and isolated. */
export type MessageObserver = (
	message: Readonly<InboundMessage>,
) => Promise<void> | void;

/** The host's channel queue, as plugins use it. */
export interface QueuePort {
	run<T>(channel: ChannelKey, task: () => Promise<T>): Promise<T>;
	/**
	 * Runs `task` as the delivery of work the shutdown drain waits for, such as a coding worker's
	 * report: the queue task it starts runs although the host is shutting down, `closed` reads
	 * false there, and the drain waits for it as for any task. A queue task that task starts in
	 * turn is refused, and `draining` stays true. It ends when the drain does; after that the task
	 * is refused as any other. Absent on a host that predates it: call `task` directly then.
	 */
	finishing?<T>(task: () => Promise<T>): Promise<T>;
	/** Tasks of the channel running or waiting. */
	size(channel: ChannelKey): number;
	/** Channels with a task running or waiting. */
	busy(): ChannelKey[];
	/**
	 * Whether the host is shutting down: a task that has not started is then refused with
	 * HostStoppingError, and a plugin that starts work on its own, such as a timer, starts none.
	 */
	readonly closed: boolean;
	/**
	 * Whether the host is shutting down, even inside `finishing`, which masks only `closed`: work
	 * that a delivery's own turn spawns, such as a transient task, starts none. Absent on a host
	 * that predates it: read `closed` then.
	 */
	readonly draining?: boolean;
	/** Called whenever a channel's count of running and waiting tasks changes. */
	onChange(listener: (channel: ChannelKey) => void): void;
}
