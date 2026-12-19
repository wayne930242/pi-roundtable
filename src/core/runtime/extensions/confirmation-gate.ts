import type {
	HeldCall,
	PendingConfirmation,
} from "../../domain/conversation.ts";
import type { OwnerIdentity } from "../../identity/owner-identity.ts";
import type { ApprovedBy, Prompts } from "../../interactions/prompts.ts";
import {
	HOLD_DESCRIBE_TIMEOUT_MS,
	type HoldCheck,
	type HoldContext,
	isPromise,
} from "../../plugin-api/holds.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import { type FileSizeOf, hostFileSizes } from "./approval-card.ts";
import { gateCardDecision, openGateCard } from "./gate-card.ts";
import {
	type AutoApprover,
	askSpeaker,
	type GateDecision,
	type Needing,
	namesOf,
	type SpeakerRef,
	unlessNamed,
	withdrawn,
} from "./gate-refusals.ts";
import { GateRequests } from "./gate-requests.ts";
import { type Grant, Grants } from "./grants.ts";
import { HandoffCards } from "./handoff-card.ts";
import { canonicalJson, mayApproveNamed } from "./held-calls.ts";
import { HoldDescriber } from "./hold-describer.ts";
import {
	type HoldTurn,
	heldCall,
	type Judgment,
	STOPPED,
} from "./hold-lookups.ts";
import { runnerHold, speakerOnly } from "./original-speaker.ts";
import { recoverCard } from "./orphan-card.ts";

export { confirmationGateExtension } from "./confirmation-gate-extension.ts";
export { unexpired } from "./held-batch.ts";
export {
	CONFIRMATION_TTL_MS,
	canonicalJson,
	confirmedTurnText,
	mayApproveNamed,
	namedApprover,
} from "./held-calls.ts";

const RESERVED =
	"Only the original speaker may confirm this pending call. It did not run. Do not retry it.";

const PRIOR_HOLD =
	"This call did not run. A task handoff cannot change a pending confirmation. Do not ask for approval of this call.";

export type { AutoApprover, GateDecision } from "./gate-refusals.ts";
export type { HoldTurn } from "./hold-lookups.ts";

/**
 * Per-conversation holds. Each approval releases one identical call, on a card or on replay.
 * Message and late-card grants carry the original requester separately from the approver.
 */
// pi-lens-ignore: large-class — one gate per conversation; its state is the held calls and their approvals
export class ConfirmationGate {
	#selectionId: string | undefined;
	/** The running turn's speaker, whom the actions it holds belong to, and who approves those a message confirmed. */
	#speaker: SpeakerRef | undefined;
	#lateSpender: SpeakerRef | undefined;
	/** Whether the running turn's conversation is private to its speaker, who then alone answers its cards. */
	#private = false;
	#auto: AutoApprover | undefined;
	readonly #requests: GateRequests;
	/** A task summary must not add calls to the batch awaiting a human answer. */
	#preserving: HandoffCards | undefined;
	/** An earlier lookup stays stale even when the handoff has already ended. */
	#handoffs = 0;
	/** Who approved each call that is running, and on which card, by tool call id, until its result is back. */
	readonly #grants = new Grants();
	readonly #holds: HoldCheck;
	readonly #owner: OwnerIdentity;
	/** Whom the running turn's held actions and refusals speak of: the turn's speaker. */
	#addressee: OwnerIdentity;
	readonly #context: HoldContext;
	readonly #tiers: ToolTiers | undefined;
	/** The sizes a card shows of the files a call sends; none for a session the runner serves. */
	readonly #fileSizes: FileSizeOf;
	/** The name a principal goes by, for telling a speaker who may approve a call; undefined when unknown. */
	readonly #nameOf:
		| ((principalId: string) => Promise<string | undefined>)
		| undefined;
	/** Asks the holds to describe a call in a turn, and hands the answers on in the order they were asked. */
	readonly #describer: HoldDescriber;
	/**
	 * Called with the held actions that remain when a plugin's withdrawal removed one from them,
	 * for whoever keeps them across a restart to keep the smaller set.
	 */
	onHeldChange: ((held: PendingConfirmation | undefined) => void) | undefined;

	/**
	 * `fileRoot` resolves local file sizes. Runner cards never inspect the host's disk.
	 * A hold that exceeds `describeTimeoutMs` gets a generic description. `nameOf` resolves
	 * the approvers a speaker who cannot approve should ask.
	 */
	constructor(
		holds: HoldCheck,
		owner: OwnerIdentity,
		pending?: PendingConfirmation,
		context: HoldContext = {},
		tiers?: ToolTiers,
		fileRoot?: string,
		describeTimeoutMs = HOLD_DESCRIBE_TIMEOUT_MS,
		nameOf?: (principalId: string) => Promise<string | undefined>,
	) {
		this.#describer = new HoldDescriber(holds, context, describeTimeoutMs);
		this.#nameOf = nameOf;
		this.#tiers = tiers;
		// A session the runner serves has its files in the runner: the host's disk says nothing of them.
		this.#fileSizes = context.runner
			? () => undefined
			: hostFileSizes(fileRoot ?? context.workspace);
		this.#holds = holds;
		this.#owner = owner;
		this.#addressee = owner;
		this.#requests = new GateRequests(pending, tiers, (held) =>
			this.onHeldChange?.(held),
		);
		this.#context = context;
	}

	/** Held actions awaiting the owner's answer; expired ones count as none. */
	pending(now = new Date()): PendingConfirmation | undefined {
		return this.#requests.pending(now);
	}

	/** Only calls this speaker may confirm enter either the replay prompt or the grant list. */
	releasable(
		speaker?: SpeakerRef,
		judged?: readonly HeldCall[],
	): PendingConfirmation | undefined {
		return this.#requests.releasable(speaker, judged);
	}

	/** Check the live legacy reservation before handing the same operation to another approval path. */
	reservedForAnother(
		tool: string,
		input: Record<string, unknown>,
		speaker: SpeakerRef | undefined,
	): boolean {
		return this.#requests.reservedForAnother(
			{ tool, input: canonicalJson(input) },
			speaker,
		);
	}

	/** A confirming message supplies the approver, never a card id. A handoff leaves the batch alone. */
	beginTurn(
		selectionId: string,
		confirmed: boolean | "task-handoff",
		addressee?: OwnerIdentity,
		speaker?: SpeakerRef,
		isPrivate = false,
		auto?: AutoApprover,
		byMessage = false,
		judged?: readonly HeldCall[],
	): void {
		this.#selectionId = selectionId;
		this.#speaker = speaker;
		const handoff = confirmed === "task-handoff";
		this.#lateSpender = byMessage && !handoff ? speaker : undefined;
		this.#private = isPrivate;
		this.#auto = handoff ? undefined : auto;
		this.#addressee = addressee ?? this.#owner;
		this.#preserving?.end();
		const previous = handoff ? this.pending() : undefined;
		if (previous) this.#handoffs++;
		this.#preserving = previous ? new HandoffCards(previous.calls) : undefined;
		this.#requests.begin(confirmed, speaker, judged, byMessage);
	}

	/** Only the current turn may offer automatic approval, never a queued decision. */
	get automatic() {
		return this.#preserving ? undefined : this.#auto;
	}

	endTurn(): void {
		this.#auto = undefined;
		this.#preserving?.end();
		this.#requests.end();
		this.#grants.clear();
	}

	/** How many held calls a plugin may still withdraw. */
	get watching(): number {
		return this.#requests.withdrawals.size + (this.#preserving?.watching ?? 0);
	}

	/** Stops watching every call, for a gate that is dropped; a card still open is closed by its own surface. */
	abandon(): void {
		this.#preserving?.end();
		this.#requests.abandon();
	}

	/** Who approved the held call running under this tool call id; undefined when it was not held or they are unknown. */
	approvedBy(toolCallId: string): ApprovedBy | undefined {
		return this.#grants.get(toolCallId)?.by;
	}

	/** The id of the card that approved the call running under this tool call id; undefined when no card did. */
	approvedPrompt(toolCallId: string): string | undefined {
		return this.#grants.get(toolCallId)?.prompt;
	}

	/** Notes who approved the call running under a tool call id, and on which card, for its `run` to read. */
	grant(toolCallId: string, grant: Grant): void {
		this.#grants.set(toolCallId, grant);
	}

	grantFor(id: string) {
		return this.#grants.get(id);
	}

	exactGrant(id: string) {
		return this.#grants.exact(id);
	}

	withinGrant<T>(id: string, grant: Grant, run: () => Promise<T>): Promise<T> {
		return this.#grants.within(id, grant, run);
	}

	/** Forgets who approved a tool call, once its result is back. */
	finish(toolCallId: string): void {
		this.#grants.delete(toolCallId);
	}

	/** Re-evaluate without spending, recording, or opening any legacy approval. */
	async inspectExact(
		tool: string,
		input: Record<string, unknown>,
		turn: HoldTurn,
		purpose: "turn" | "live" | "receipt" = "turn",
	) {
		return this.#describer.inspectExact(
			tool,
			input,
			turn,
			this.#tiers,
			purpose,
		);
	}

	/** Returns the reason a call is held, or undefined to let it run. */
	hold(tool: string, input: Record<string, unknown>): string | undefined {
		if (this.reservedForAnother(tool, input, this.#speaker)) return RESERVED;
		if (this.#preserving?.blocks(tool, input)) return PRIOR_HOLD;
		if (this.#requests.recovery(tool, input)) return RESERVED;
		const needing = this.#needing(tool, input);
		if (!needing || !("held" in needing)) return undefined;
		if (needing.reserved || this.#requests.reservation(needing.held))
			return RESERVED;
		return this.#preserving ? PRIOR_HOLD : this.#record(needing.held);
	}

	/**
	 * Like `hold`, but asks the owner on a card first when `prompts` is given: their approval runs
	 * the call, their refusal blocks it, and only an expired card holds it.
	 */
	async review(
		tool: string,
		input: Record<string, unknown>,
		ask?: { prompts: Prompts; asker: string; signal?: AbortSignal },
		turn?: HoldTurn,
	): Promise<string | undefined> {
		return (await this.decide(tool, input, ask, turn)).reason;
	}

	/** Like review, with card evidence and refusal status for the tool's progress and result. */
	async decide(
		tool: string,
		input: Record<string, unknown>,
		ask?: { prompts: Prompts; asker: string; signal?: AbortSignal },
		turn?: HoldTurn,
		parameters?: unknown,
	): Promise<GateDecision> {
		if (this.reservedForAnother(tool, input, this.#speaker))
			return { reason: RESERVED, refused: "held" };
		const preserving = this.#preserving;
		if (preserving?.blocks(tool, input))
			return { reason: PRIOR_HOLD, refused: "held" };
		const recovery = this.#requests.recovery(tool, input);
		if (recovery)
			return recoverCard(recovery, input, ask, turn, {
				requests: this.#requests,
				speaker: this.#speaker,
				tiers: this.#tiers,
				describer: this.#describer,
				sizeOf: this.#fileSizes,
				parameters,
				minTier: () => this.#holds.approvalTier?.(tool, input, this.#context),
			});
		const handoffs = this.#handoffs;
		const current = () => this.#handoffs === handoffs && !preserving?.closed;
		const found = this.#needingIn(tool, input, turn, current);
		const needing = isPromise(found) ? await found : found;
		if (needing === STOPPED || !current())
			return { reason: "The turn was stopped." };
		const blocked = {
			reason: "The held operation is unavailable. It did not run.",
		};
		if (turn?.available && !(await turn.available())) return blocked;
		if (!current()) return { reason: "The turn was stopped." };
		if (!needing) return {};
		if ("released" in needing) {
			const { by, prompt } = needing.released;
			return {
				...(turn?.available && !by ? { anonymousRelease: true as const } : {}),
				...(by ? { approvedBy: by } : {}),
				...(prompt ? { approvedPrompt: prompt } : {}),
			};
		}
		if (preserving)
			return preserving.decide(needing, ask, {
				speaker: this.#speaker,
				isPrivate: this.#private,
				addressee: this.#addressee,
				tiers: this.#tiers,
				sizeOf: this.#fileSizes,
				parameters,
				signal: turn?.signal,
			});
		if (needing.reserved) return { reason: RESERVED, refused: "held" };
		const prior = this.#requests.reservation(needing.held);
		if (prior) {
			if (!ask || !this.#requests.retry(prior, needing.held, this.#speaker))
				return { reason: RESERVED, refused: "held" };
			needing.held = prior;
		}
		const call = needing.held;
		const watch = needing.supersede
			? this.#requests.withdrawals.watch(call, needing.supersede)
			: undefined;
		if (watch?.withdrawn) return withdrawn(call);
		/** Holds the call for a message, no card being open for it. */
		const held = async (refused: "held" | "expired") => {
			// A withdrawn call is never held again, whatever the card said last.
			if (watch?.withdrawn) return withdrawn(call);
			if (watch) watch.card = false;
			return { reason: await this.#held(call), refused };
		};
		// Outside a turn there is no speaker whose conversation could be in yolo mode.
		const auto =
			turn && !speakerOnly(call)
				? this.#auto?.(call, { speakerOnly: false })
				: undefined;
		if (auto) {
			watch?.end();
			return { approvedBy: auto };
		}
		if (!ask) return held("held");
		// In a private conversation only its person answers: a call that names others is not theirs.
		if (this.#private && !mayApproveNamed(this.#speaker, call))
			return held("held");
		const personal = speakerOnly(call);
		if (personal)
			this.#requests.waitOnCard(call, this.#selectionId, this.#speaker);
		let answer: Awaited<ReturnType<typeof openGateCard>>;
		try {
			answer = await openGateCard(
				ask,
				needing,
				watch,
				parameters,
				this.#fileSizes,
				this.#tiers,
				this.#requests,
				this.#speaker,
			);
		} catch (error) {
			if (!current()) this.#requests.detachCard(call, watch);
			else if (personal) this.#requests.closeCard(call, !!prior);
			throw error;
		}
		if (turn?.available && !(await turn.available())) {
			this.#requests.detachCard(call, watch);
			return blocked;
		}
		// A card from a stopped turn cannot grant or append under a handoff's speaker.
		if (!current()) {
			if (answer.answer !== "pending") this.#requests.detachCard(call, watch);
			return { reason: "The turn was stopped." };
		}
		if (personal && !this.#requests.answerable(call)) {
			watch?.end();
			return watch?.withdrawn
				? withdrawn(call)
				: {
						reason: "The request is no longer active. It did not run.",
						refused: "expired",
					};
		}
		const decision = await gateCardDecision(answer, needing, watch, {
			isPrivate: this.#private,
			speaker: this.#speaker,
			addressee: this.#addressee,
			held,
		});
		if (personal && decision.refused !== "pending")
			this.#requests.closeCard(
				call,
				decision.refused === "held" || decision.refused === "expired",
			);
		return decision;
	}

	/** What a call needs when a rule holds it; undefined when none does. */
	#needing(tool: string, input: Record<string, unknown>): Needing | undefined {
		const action = this.#holds(tool, input, this.#context);
		if (!action) return this.#ranUnheld(tool, input);
		const classes = this.#holds.classesOf?.(tool, input, this.#context);
		const personal = runnerHold(classes) && this.#speaker?.tier !== "owner";
		return this.#unlessApproved(tool, input, {
			action,
			classes,
			...(personal && { speakerOnly: true }),
		});
	}

	/** In-turn holds may look things up first; a stopped turn opens no card. */
	#needingIn(
		tool: string,
		input: Record<string, unknown>,
		turn: HoldTurn | undefined,
		current: () => boolean,
	):
		| Needing
		| undefined
		| typeof STOPPED
		| Promise<Needing | undefined | typeof STOPPED> {
		if (!turn || !this.#holds.inTurn) return this.#needing(tool, input);
		return this.#describer.describe(tool, input, turn, (judged) => {
			// A lookup outliving its handoff must not spend the next speaker's grant.
			if (judged === STOPPED || !current()) return STOPPED;
			return judged
				? this.#unlessApproved(tool, input, judged)
				: this.#ranUnheld(tool, input);
		});
	}

	/** A call no hold stops runs as the one a late approval was for, so that approval is spent. */
	#ranUnheld(
		tool: string,
		input: Record<string, unknown>,
	): Needing | undefined {
		const key = { tool, input: canonicalJson(input) };
		const held = this.#requests.reservation(key);
		if (held) {
			const released = this.#requests.spend(
				held,
				this.#speaker,
				this.#lateSpender,
			);
			return released ? { released } : { held, reserved: true };
		}
		this.#requests.ranUnheld(key);
		return undefined;
	}

	/** Match a fresh policy against a single message or late-card grant. */
	#unlessApproved(
		tool: string,
		input: Record<string, unknown>,
		judged: Judgment,
	): Needing {
		const tier = this.#holds.approvalTier?.(tool, input, this.#context);
		const call = heldCall(tool, input, judged, tier);
		const spent =
			this.#preserving || judged.supersede?.aborted
				? undefined
				: this.#requests.spend(call, this.#speaker, this.#lateSpender);
		if (spent) return { released: spent };
		return {
			held: call,
			...(judged.copy ? { copy: judged.copy } : {}),
			...(judged.supersede ? { supersede: judged.supersede } : {}),
			...(judged.onDeclined ? { onDeclined: judged.onDeclined } : {}),
		};
	}

	/** Records the call as held and returns what the model is told about it. */
	#record(call: HeldCall): string {
		this.#remember(call);
		const refusal = unlessNamed(
			call,
			this.#speaker,
			this.#addressee,
			this.#private,
		);
		return refusal ? refusal([], false) : askSpeaker(this.#addressee, call);
	}

	/** As in #record, looking up the named approvers when the speaker is not one. */
	async #held(call: HeldCall): Promise<string> {
		this.#remember(call);
		const refusal = unlessNamed(
			call,
			this.#speaker,
			this.#addressee,
			this.#private,
		);
		if (!refusal) return askSpeaker(this.#addressee, call);
		const { names, missing } = await namesOf(
			this.#nameOf,
			call.approverIds ?? [],
		);
		return refusal(names, missing);
	}

	#remember(call: HeldCall): void {
		this.#requests.remember(call, this.#selectionId, this.#speaker);
	}
}
