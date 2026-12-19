import type { TransactionSQL } from "bun";
import type { TurnConversation } from "../domain/ports.ts";
import type {
	AgentTurnScope,
	ChannelKey,
	TurnSelection,
} from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";

export interface ManagedRef {
	ref: string;
	generation: string;
}

/** Display only. Neither the text nor a decision receipt is execution input. */
export interface ManagedCard extends ManagedRef {
	source: string;
	presenter: string;
	requester: string;
	message: string;
	copy?: { label?: string; text: string };
	prompt?: string;
	heldAt: number;
	expiresAt: number;
	phase:
		| "open"
		| "queued"
		| "declined"
		| "cancelled"
		| "stopped"
		| "stopping"
		| "dispatched"
		| "withdrawn"
		| "expired"
		| "stale"
		| "succeeded"
		| "failed"
		| "unknown";
	decision?: { choice: "approve" | "decline"; at: number };
	stoppedAt?: number;
	/** Only with current Stop authority and a local route to cancel this call. */
	target?: string;
}

/** Server only. proof is the producer's durable, non-secret origin locator, never a bearer token. */
export interface ManagedCall {
	turnId: string;
	proof: string;
	occurrence: string;
	channel: ChannelKey;
	session: ChannelKey;
	speaker: Speaker;
	agent?: AgentTurnScope;
	kind: string;
	conversation: TurnConversation;
	origin?: string;
	provenance?: "handoff";
	selection: TurnSelection;
	tool: string;
	input: Readonly<Record<string, unknown>>;
}

export interface ManagedBinding {
	/** Session/seat, definition, selection, runner and source proof generation. */
	generation: string;
	/** Versioned target and registration/provider, not display labels. */
	target: string;
	provider: string;
	policy: string;
	requesterPrincipalId: string;
	/** True only if this source can reconstruct this operation and its hooks after restart. */
	rebind: boolean;
	expiresAt?: number;
}

export interface ManagedCheck {
	kind:
		| "publish"
		| "read"
		| "decide"
		| "control"
		| "stop"
		| "reissue"
		| "dispatch"
		| "effect";
	/** Opaque server session supplied by the adapter. Never accept an actor from the wire. */
	admission?: object;
	requestId?: string;
	/** The original approved request for a queued or running target, never the Stop request. */
	decisionRequestId?: string;
	choice?: "approve" | "decline";
	prompt?: string;
	key?: ManagedRef;
}

export interface ManagedAccess {
	/** Recheck synchronous source/session veto after awaits, including immediately before execution. */
	current(): boolean;
	actor?: Speaker;
	read?: boolean;
	decide?: boolean;
	stop?: boolean;
	/** Only when the authenticated decision is also a press of this native card. */
	approvedPrompt?: string;
}

/** If close() aborts withdraw as part of native prompt cleanup, it must do
 * so synchronously, before returning. An earlier or later abort, even in a
 * microtask, is a veto and can suppress the pending decline callback. */
export interface ManagedGrace {
	prompt: string;
	expiresAt: number;
	withdraw?: AbortSignal;
	/** Connect the native pending prompt to this exact decision and Stop, not a text resumption. */
	published(key: ManagedRef): void;
	close(): void;
}

export interface ManagedSource {
	name: string;
	version: number;
	/** Registered defineTool contributions whose holds this source owns. */
	tools: readonly string[];
	/** Re-resolve the effective provider, target, policy and proven requester at use time. */
	resolve(call: ManagedCall): ManagedBinding | undefined;
	/** Lock the origin before the operation, verify the original turn, requester, speaker and
	 * batch rights, and derive current identity, visibility and independent permissions from
	 * the server session. No actor is needed to publish. Missing proof refuses the request.
	 * Checks may repeat under lock; never cancel work here. Use the queued signal after commit. */
	check(
		tx: TransactionSQL,
		call: ManagedCall,
		event: ManagedCheck,
	): Promise<ManagedAccess | undefined>;
	/** Optional interactive grace handoff. No late speech or approval callback. */
	grace?(
		call: ManagedCall,
		signal: AbortSignal,
	): Promise<ManagedGrace | undefined>;
	/** For a source with its own admission queue, e.g. a task. Must queue on the original
	 * session, bind requestId to its Stop and call run only after its admission commits. */
	enqueue?(
		call: ManagedCall,
		requestId: string,
		signal: AbortSignal,
		run: () => Promise<void>,
	): Promise<void>;
}

/** One runtime-issued object per originating run. A failed run discards automatically.
 * Commit only after the producer's own history/lease has committed.
 * A withdrawal can fail after another prompt has been published. In that case
 * commit() rejects, but the runtime still owns that prompt and notifies watchers
 * to check the current cards. Do not retry the origin or close the prompt. */
export interface ManagedOrigin {
	commit(): Promise<void>;
	discard(): void;
}

/** Built-in Pi runtime capability. Registration and passing the returned origin to a
 * turn are both required. An admission is an opaque, source-authenticated server object. */
export interface ManagedApprovals {
	register(source: ManagedSource): {
		begin(origin: { turnId: string; proof: string }): ManagedOrigin;
	};
	watch(invalidate: () => void): () => void;
	list(admission: object): Promise<ManagedCard[]>;
	read(admission: object, ref: string): Promise<ManagedCard | undefined>;
	decide(
		admission: object,
		request: ManagedRef & { requestId: string; choice: "approve" | "decline" },
	): Promise<ManagedCard | undefined>;
	/** Exact Stop lookup for a reader with Stop authority but no decision rights. */
	control(
		admission: object,
		key: ManagedRef,
	): Promise<{ target: string } | undefined>;
	/** Only an authorized caller with the exact target can receive the optional
	 * notice that this runtime cannot reach the executor. No receipt is returned. */
	stop(
		admission: object,
		request: ManagedRef & { requestId: string; target: string },
		onUnavailable?: () => void,
	): Promise<
		| Pick<
				ManagedCard,
				"ref" | "generation" | "phase" | "stoppedAt" | "decision"
		  >
		| undefined
	>;
	reissue(admission: object, key: ManagedRef): Promise<ManagedCard | undefined>;
}
