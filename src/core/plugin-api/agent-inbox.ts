import type { ScheduledOutcome } from "../contract/channels.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";

/** A person's request runs as that person. A report runs as the host, with an untrusted body. */
export type InboxMessage = (
	| { kind: "handoff"; speaker: Speaker }
	| { kind: "report" }
) & {
	/** Sender and origin as the receiving agent should see them. */
	from: string;
	text: string;
	/** Host instructions, separate from the sender and body. */
	guidance?: string;
	/** Post this text in the same room before starting the turn. A failed post aborts delivery. */
	visible?: string;
};

/** A refused handoff posts nothing. An accepted one may still be skipped when the queue rechecks it. */
export type InboxReceipt =
	| {
			status: "accepted";
			agent: { name: string; displayName: string };
			room: ChannelKey;
			/** Never rejects. Do not await this from a turn that might hold the destination queue. */
			outcome: Promise<ScheduledOutcome>;
	  }
	| {
			status: "refused";
			reason: "unknown" | "group" | "temporary" | "archived" | "unavailable";
			message: string;
	  };

/** Delivers to a permanent agent, preferring its first owners-only room over its usual channel. */
export interface AgentInbox {
	deliver(agent: string, message: InboxMessage): Promise<InboxReceipt>;
}
