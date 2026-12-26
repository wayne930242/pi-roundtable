import type { TransactionSQL } from "bun";
import type { TurnConversation } from "../domain/ports.ts";
import type {
	AgentTurnScope,
	ChannelKey,
	TurnSelection,
} from "../domain/sessions.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { ApprovalDetails } from "../interactions/prompts.ts";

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

/** A producer's durable locator for one claimed firing, not a reusable grant. */
export interface ManagedOccasion {
	readonly kind: "schedule" | "standing";
	readonly proof: string;
}

/** Frozen by the trusted surface adapter. Never construct from a request body. */
export interface ManagedAdmission {
	readonly surface: string;
	readonly principalId: string;
	/** The authenticated speaker identity, not a display name. */
	readonly identity: string;
	current(): boolean;
}

/** A contribution owns the registration and effective target across all sources. */
export interface ManagedTool {
	/** Bump when registration or execution semantics change, including across restart. */
	readonly version: number;
	/** The one rule that describes this operation. Defaults to the defineTool rule. */
	readonly holdRule?: string;
	/** Instead of holdRule: every describing rule in chain order, never a list of alternatives.
	 * Audience and tier restrictions apply even from rules that supply no description. */
	readonly holdRules?: readonly string[];
	/** Synchronous, side-effect free. Return nothing if either versioned fact is unknown. */
	bind(
		call: Readonly<ManagedCall>,
	): Pick<ManagedBinding, "target" | "provider"> | undefined;
}

/** Server only. proof is the producer's durable, non-secret origin locator, never a bearer token. */
export interface ManagedCall {
	turnId: string;
	proof: string;
	occurrence: string;
	occasion?: ManagedOccasion;
	channel: ChannelKey;
	session: ChannelKey;
	speaker: Speaker;
	agent?: AgentTurnScope;
	kind: string;
	conversation: TurnConversation;
	origin?: string;
	provenance?: "handoff";
	helperHandoff?: true;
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
	/** For `auto`, revalidate the original turn before YOLO execution, without a human admission. */
	kind:
		| "publish"
		| "auto"
		| "read"
		| "decide"
		| "control"
		| "stop"
		| "reissue"
		| "dispatch"
		| "effect";
	/** Opaque server session supplied by the adapter. Never accept an actor from the wire. */
	admission?: ManagedAdmission;
	requestId?: string;
	/** A read of a non-open operation: prove its origin, not eligibility for another spend. */
	receipt?: true;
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
	/** A committed decision on this generation, not an execution result. A receipt
	 * can arrive before the writer, in which case the actor's name is omitted.
	 * A close alone is never an approval. */
	decided?(choice: "approve" | "decline", by?: string): void;
	close(): void;
}

export interface ManagedSource {
	name: string;
	version: number;
	/** Registered tools whose holds this source owns. */
	tools: readonly string[];
	/** Only origin facts. The runtime obtains the target and provider from the tool. */
	resolve(
		call: ManagedCall,
	): Omit<ManagedBinding, "target" | "provider"> | undefined;
	/** Lock the origin before the operation, verify the original turn, requester, speaker and
	 * batch rights, and derive current identity, visibility and independent permissions from
	 * the server session. No actor is needed to publish. Missing proof refuses the request.
	 * Checks may repeat under lock; never cancel work here. Use the queued signal after commit. */
	check(
		tx: TransactionSQL,
		call: ManagedCall,
		event: ManagedCheck,
	): Promise<ManagedAccess | undefined>;
	/** For status only: does this open call still have a live source? Lock on
	 * the given transaction. Never decides, displays or releases an operation. */
	waiting?(tx: TransactionSQL, call: ManagedCall): Promise<boolean>;
	/** Optional interactive grace handoff. No late speech or approval callback. */
	grace?(
		call: ManagedCall,
		signal: AbortSignal,
		/** Display data from the exact policy. Reserve the prompt now; present only at published(). */
		presentation?: {
			title: string;
			message: string;
			details: ApprovalDetails;
			speakerOnly: boolean;
			approvers?: readonly string[];
			heldAt: number;
			expiresAt: number;
		},
	): Promise<ManagedGrace | undefined>;
	/** For a source with its own admission queue, e.g. a task. Must queue on the original
	 * session, bind requestId to its Stop and call run only after its admission commits. */
	enqueue?(
		call: ManagedCall,
		requestId: string,
		signal: AbortSignal,
		run: () => Promise<void>,
		/** Recheck the original admission and actor under the queue's own locks.
		 * A source requiring this fence must reject an older runtime without it. */
		admission?: {
			current(): boolean;
			recheck(tx: TransactionSQL): Promise<boolean>;
		},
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
	/** Server locators handed off by this origin, not a current view or a grant. After commit
	 * settles (even on rejection), re-read each with a fresh admission before presenting it. */
	published?(): readonly ManagedRef[];
}

/** Built-in Pi runtime capability. Registration and passing the returned origin to a
 * turn are both required. An admission is an opaque, source-authenticated server object. */
export interface ManagedApprovals {
	/** Register after session linking, during preflight. Missing or ambiguous tool owners fail registration. */
	register(source: ManagedSource): {
		begin(origin: {
			turnId: string;
			proof: string;
			occasion?: ManagedOccasion;
			/** Release per-turn watches after discard or an empty commit. Otherwise
			 * keep them through the last possible deadline of the published calls. */
			settled?(latestDeadline: number | undefined): void;
		}): ManagedOrigin;
	};
	/** The registered union, not proof of applicability to any particular turn. */
	coverage(): readonly string[];
	/** Recognize only the exact objects the adapter issued, e.g. via a private WeakSet. */
	adapter(
		surface: string,
		issued: (admission: ManagedAdmission) => boolean,
		/** For request-scoped logins. Recheck the original credential during each
		 * source authorization. Keep current() live through every later await.
		 * Before the response, each new committed ticket takes one additional
		 * hold; its release runs once on retirement, independently of the request. */
		lifetime?: {
			recheck(admission: ManagedAdmission): Promise<boolean>;
			retain(admission: ManagedAdmission): () => void;
		},
	): void;
	/** Lock and revalidate this occurrence before source checks. For control, stop and
	 * receipt (a read after the decision closed), prove the original occurrence independently
	 * of eligibility to spend it. Keep a synchronous veto valid across subsequent awaits,
	 * including the final policy lookup before execution. */
	occasion(
		kind: ManagedOccasion["kind"],
		verify: (
			tx: TransactionSQL,
			call: ManagedCall,
			purpose: ManagedCheck["kind"] | "receipt",
		) => Promise<Pick<ManagedAccess, "current"> | undefined>,
	): void;
	watch(invalidate: () => void): () => void;
	/** Synchronous delivery fence for the exact object returned by list or read.
	 * After composing other sources, drop the view if its original proof no longer
	 * holds. The turn identifies one occurrence, never a permission to replay it. */
	delivery?(
		admission: ManagedAdmission,
		card: ManagedCard,
	): { turnId: string; scheduled?: true } | undefined;
	list(admission: ManagedAdmission): Promise<ManagedCard[]>;
	read(
		admission: ManagedAdmission,
		ref: string,
	): Promise<ManagedCard | undefined>;
	decide(
		admission: ManagedAdmission,
		request: ManagedRef & { requestId: string; choice: "approve" | "decline" },
	): Promise<ManagedCard | undefined>;
	/** Exact Stop lookup for a reader with Stop authority but no decision rights. */
	control(
		admission: ManagedAdmission,
		key: ManagedRef,
	): Promise<{ target: string } | undefined>;
	/** Only an authorized caller with the exact target can receive the optional
	 * notice that this runtime cannot reach the executor. No receipt is returned. */
	stop(
		admission: ManagedAdmission,
		request: ManagedRef & { requestId: string; target: string },
		onUnavailable?: () => void,
	): Promise<
		| Pick<
				ManagedCard,
				"ref" | "generation" | "phase" | "stoppedAt" | "decision"
		  >
		| undefined
	>;
	reissue(
		admission: ManagedAdmission,
		key: ManagedRef,
	): Promise<ManagedCard | undefined>;
}
