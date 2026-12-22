import type { TransactionSQL } from "bun";
import type { TranscriptEntry, TurnResult } from "../domain/conversation.ts";
import type { AgentTurnScope, ChannelKey } from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";

/** The part of a run lease that a task turn uses. Only its final result can signal a hold or failure. */
export interface TaskTurnLease {
	update(
		sequence: number,
		activity: "running" | "using-tool" | "writing",
	): Promise<boolean>;
	/** False when this turn no longer owns the conversation. `failure` says why a blocked turn ended. */
	finish(
		sequence: number,
		status: "idle" | "stopped" | "waiting" | "blocked",
		failure?: "timeout",
	): Promise<boolean>;
}

/** A trusted manager scoped to the authenticated speaker, never a request body. */
export interface TaskSessionResolver {
	/** Only a live, still assigned session. Never reuse a conversation id, even after reassignment. */
	resolveSession(
		conversationId: string,
	): Promise<
		(NonNullable<AgentTurnScope["task"]> & { agent: string }) | undefined
	>;
	/** Called once per verified, dequeued turn. Omit for conversations without status cards. */
	startRun?(conversationId: string): Promise<TaskTurnLease>;
}

/**
 * Open an existing task conversation for the authenticated speaker with their own manager.
 * Pass neither a client-supplied speaker nor a manager scoped to another principal. Only the
 * conversation id comes from the client. A refused operation rejects before returning any text.
 */
export type OpenTaskConversation = {
	(
		speaker: Speaker,
		manager: TaskSessionResolver,
		conversationId: string,
	): Promise<TaskConversation>;

	/** Bind a transported task request before asynchronous preparation. The authenticated
	 * ledger manager admits its revision and any reopen atomically. Within submit, open the
	 * conversation on that same manager and pass the request id once to run or handoff. */
	withSubmission?<T>(
		speaker: Speaker,
		manager: TaskSessionResolver,
		request: {
			taskId: string;
			conversationId: string;
			requestId: string;
			version: number;
			resume: boolean;
			/** Refuse ordinary speech or handoff if this campaign has closed, including while queued. */
			requireUnclosed?: true;
			/** Lock the original surface login in the dispatch transaction. Only true permits dispatch. */
			checkSession?(tx: TransactionSQL): Promise<boolean>;
			recheck(): Promise<void>;
			veto(): boolean;
		},
		submit: (version: number) => Promise<T>,
	): Promise<T>;
};

/** A claim's handle to one conversation. Access and assignment are checked again on every operation.
 * The optional beforeDispatch check runs inside the queue after any confirmation decision. It may
 * run more than once before the turn starts. Throw to refuse a stale request.
 * After live resolution, veto runs synchronously before recording, dispatching or stopping.
 * Return true to refuse. Only false passes, and never replaces a core check. For a turn with
 * a ledger history writer, veto receives the task version read after resolving the assignment.
 * Ledger-backed callers may correlate a submission with a fresh lowercase UUID v4 requestId.
 * It neither grants access nor makes a retry safe: a spent id cannot submit a second turn. */
export interface TaskConversation {
	/** The queue and event key. Not a room, a message target or proof of access. */
	readonly channel: ChannelKey;
	/** Queue direct human speech. Only this caller receives the result; no room gets a copy.
	 * `unsaved` is present only on a Stop before the ledger recorded this input. */
	run(
		text: string,
		beforeDispatch?: () => Promise<void>,
		veto?: (version: number | undefined) => boolean,
		requestId?: string,
	): Promise<TurnResult & { unsaved?: true }>;
	/** After verifying the closing, queue the owner's words with an explanation-only
	 * system instruction for this turn. Never substitute an ordinary run if absent. */
	followup?(
		text: string,
		beforeDispatch: () => Promise<void>,
		veto: (version: number | undefined) => boolean,
		requestId: string,
	): Promise<TurnResult & { unsaved?: true }>;
	/** Queue a handoff, never a confirmation or direct speech in the new conversation. */
	handoff(
		text: string,
		beforeDispatch?: () => Promise<void>,
		veto?: (version: number | undefined) => boolean,
		requestId?: string,
	): Promise<TurnResult>;
	/** Capture the local turn at call time, before any wait. True is cancellation or a runtime acknowledgement, not exit. */
	stop(veto?: () => boolean): Promise<boolean>;
	/** For transported requests, never fall back to stop(). A missing or stale target returns false. */
	stopRequest?(
		requestId: string | null,
		veto?: () => boolean,
	): Promise<boolean>;
	recentTranscript(limit: number): Promise<TranscriptEntry[]>;
}
