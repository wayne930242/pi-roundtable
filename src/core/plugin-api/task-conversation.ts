import type { TranscriptEntry, TurnResult } from "../domain/conversation.ts";
import type { AgentTurnScope, ChannelKey } from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";

/** A trusted manager scoped to the authenticated speaker, never a request body. */
export interface TaskSessionResolver {
	/** Only a live, still assigned session. Never reuse a conversation id, even after reassignment. */
	resolveSession(
		conversationId: string,
	): Promise<
		(NonNullable<AgentTurnScope["task"]> & { agent: string }) | undefined
	>;
}

/**
 * Open an existing task conversation for the authenticated speaker with their own manager.
 * Pass neither a client-supplied speaker nor a manager scoped to another principal. Only the
 * conversation id comes from the client. A refused operation rejects before returning any text.
 */
export type OpenTaskConversation = (
	speaker: Speaker,
	manager: TaskSessionResolver,
	conversationId: string,
) => Promise<TaskConversation>;

/** A claim's handle to one conversation. Access and assignment are checked again on every operation. */
export interface TaskConversation {
	/** The queue and event key. Not a room, a message target or proof of access. */
	readonly channel: ChannelKey;
	/** Queue direct human speech. Only this caller receives the result; no room gets a copy. */
	run(text: string): Promise<TurnResult>;
	/** Queue a handoff, never a confirmation or direct speech in the new conversation. */
	handoff(text: string): Promise<TurnResult>;
	/** Stop only the running turn, without waiting behind it. */
	stop(): Promise<boolean>;
	recentTranscript(limit: number): Promise<TranscriptEntry[]>;
}
