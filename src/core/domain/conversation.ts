import type { InboundMessage } from "../contract/channels.ts";
import type { Tier } from "../identity/speakers.ts";
import type { ManagedRef } from "../plugin-api/managed-approvals.ts";
import type { ChannelKey } from "./sessions.ts";

/** Reactions on a message sent during a turn: added to that turn, or waiting for its own. */
export const STEERED_MARK = "↪️";
export const QUEUED_MARK = "⏳";
export type { ChannelKey, InboundMessage };

export interface TranscriptEntry {
	role: "user" | "assistant";
	text: string;
}

/** One tool call held for the owner's confirmation, exactly as the model made it. */
export interface HeldCall {
	tool: string;
	/** The call's input as canonical JSON; only an identical call is released. */
	input: string;
	/** What the call would do, in plain words. */
	action: string;
	/** The lowest tier that may approve it, when higher than its tool's own; see `HoldRule.approvalTier`. */
	minTier?: Tier;
	/**
	 * The principal ids that may approve it instead of the speaker whose turn held it, as the tool's
	 * `approvers` named them; the owners may still. Absent when the tool names none, and an empty
	 * list leaves the owners alone. They are kept with the call, so a message that confirms it after
	 * a restart honors them; a private conversation ignores them.
	 */
	approverIds?: string[];
	/**
	 * The hold classes of the rules that held it, as `<rule>.<class>` ids (see `HoldRule.holdClasses`),
	 * or a rule's bare name for a rule that reports none, kept with the call across a restart. Absent for a call held before 0.23 or by a check that
	 * has no classes: its classes are unknown, and yolo mode always asks a card for it.
	 */
	holdClasses?: string[];
	/** Only the original principal may approve. Older runner-shell calls without a flag also require them. */
	speakerOnly?: boolean;
	/** Preserved when a partial release moves this call into a different speaker's batch. Null means unknown. */
	originalPrincipalId?: string | null;
	/** Original batch of a personal call retained alongside newer requests. Milliseconds survive JSON storage. */
	personalHold?: { heldAt: number; selectionId: string; speakerId?: string };
	/** This personal call awaits its actual card answer, not a message. Never proof of a press. */
	awaitingCard?: true;
	/** Its tool is private: no text everyone reads repeats `input`, also once the plugin is gone. */
	private?: true;
}

export interface PendingConfirmation {
	/** The id of the TurnSelection whose turn held the calls; the caller resolves it on replay. */
	selectionId: string;
	heldAt: Date;
	calls: HeldCall[];
	/**
	 * The speaker whose turn held the calls, by their id on the surface. Besides the owners, only
	 * they may approve them, at a tier that holds them; without one, the owners alone may.
	 */
	speakerId?: string;
	/**
	 * The principal of that speaker, who approves them on any of their identities; absent for
	 * calls held before 0.9, which are matched by `speakerId`.
	 */
	principalId?: string;
}

/** A file produced for a reply; data is raw bytes, not a path or base64. */
export interface ReplyFile {
	name: string;
	data: Uint8Array;
}

export type TurnResult =
	| { ok: true; text: string; thinking?: string; files?: ReplyFile[] }
	| { ok: false; error: Error; stopped?: true };

/**
 * Who a reply speaks as on a surface that shows authors, such as an agent in a room: the name to
 * show and, for an agent of the agent team, its stable name.
 */
export interface PostAuthor {
	/** The name to show, such as an agent's display name. */
	name: string;
	/** The agent's name, when an agent of the agent team speaks. */
	agent?: string;
}

/**
 * A message between two agents of the team, which a surface that shows cards draws as a small card
 * that opens to the whole text.
 */
export interface IntercomCard {
	/** Only a status label, with no request or report body. */
	stateOnly?: true;
	/** A more specific ending for a built-in helper, never the report's words. */
	outcome?: "stopped" | "waiting" | "question";
	/** `sent`: a request the author sent; `answered`: the answer that came back; `failed`: none came. */
	kind: "sent" | "answered" | "failed";
	/** The agent the request went to, which also gives the answer: its stable name and the name it shows. */
	peer: { name: string; displayName: string };
	/** The whole text: the request, the answer, or why no answer came. */
	text: string;
}

export interface OutboundReply {
	/** Server-only locators on the original personal schedule reply. Recheck admission with
	 * managedApprovals.read before display; never serialize these into history or a broadcast. */
	scheduledApprovals?: readonly ManagedRef[];
	/** The assistant's thinking for this turn, posted as a quiet line before the card. */
	thinking?: string;
	/** PNG card, absent when rendering failed or the channel shows none. */
	card?: Uint8Array;
	/** Message texts in posting order; the card is posted before them. */
	chunks: string[];
	/** Files the run produced, posted after the text. */
	files?: ReplyFile[];
	/**
	 * Who speaks, for a surface that shows authors, such as a room of an agent. Absent = the
	 * assistant. Discord posts agents through webhooks and ignores it.
	 */
	author?: PostAuthor;
	/** Set only on the reply for a turn that ended in an error. A surface may show it; Discord ignores it. */
	failed?: true;
	/**
	 * Set on a message between agents: a surface that shows cards draws it in place of `chunks`,
	 * which carry the same as a short line and the text for a surface that shows none.
	 */
	intercom?: IntercomCard;
	/**
	 * Called by a surface that knows its messages' ids, with the id of each message the reply becomes,
	 * once it is posted, in posting order. The host sets it when something waits to know which message
	 * a turn ended with; a surface that never calls it leaves that unknown.
	 */
	posted?(messageId: string): void;
}
