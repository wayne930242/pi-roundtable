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
	approverOf,
	askSpeaker,
	type GateDecision,
	type Needing,
	namesOf,
	type Release,
	remembered,
	type SpeakerRef,
	unlessNamed,
	withdrawn,
} from "./gate-refusals.ts";
import { type Grant, Grants } from "./grants.ts";
import {
	canonicalJson,
	mayApproveNamed,
	sameCall,
	spendApproval,
	unexpired,
} from "./held-calls.ts";
import { HoldDescriber } from "./hold-describer.ts";
import {
	type HoldTurn,
	heldCall,
	type Judgment,
	STOPPED,
} from "./hold-lookups.ts";
import { LateReleases } from "./late-releases.ts";

export { confirmationGateExtension } from "./confirmation-gate-extension.ts";
export {
	CONFIRMATION_TTL_MS,
	canonicalJson,
	confirmedTurnText,
	mayApproveNamed,
	namedApprover,
	unexpired,
} from "./held-calls.ts";

import { Withdrawals } from "./withdrawals.ts";

const PRIOR_HOLD =
	"This call did not run. A task handoff cannot change a pending confirmation. Do not ask for approval of this call.";

export type { AutoApprover, GateDecision } from "./gate-refusals.ts";
export type { HoldTurn } from "./hold-lookups.ts";

/**
 * Per-channel state of held actions. With the owner's prompts bound, a call that needs their
 * confirmation waits for their answer on a card and runs or is refused in the same turn. Otherwise,
 * or when the card expires, the call is held: it records its tool and exact input, and the
 * owner's next message either confirms them, which lets each identical call run once in that
 * turn, or drops them.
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
	#pending: PendingConfirmation | undefined;
	/** A task summary must not add calls to the batch awaiting a human answer. */
	#preserving = false;
	#approved: Release[] = [];
	readonly #late = new LateReleases();
	/** Who approved each call that is running, and on which card, by tool call id, until its result is back. */
	readonly #grants = new Grants();
	readonly #holds: HoldCheck;
	readonly #owner: OwnerIdentity;
	/** Whom the running turn's held actions and refusals speak of: the turn's speaker. */
	#addressee: OwnerIdentity;
	readonly #context: HoldContext;
	readonly #tiers: ToolTiers | undefined;
	/** Where the session's relative file paths resolve, for the sizes a card shows. */
	/** The sizes a card shows of the files a call sends; none for a session the runner serves. */
	readonly #fileSizes: FileSizeOf;
	/** The name a principal goes by, for telling a speaker who may approve a call; undefined when unknown. */
	readonly #nameOf:
		| ((principalId: string) => Promise<string | undefined>)
		| undefined;
	/** The held calls a partial release kept, until this turn records a hold of its own. */
	#kept: PendingConfirmation | undefined;
	/** Asks the holds to describe a call in a turn, and hands the answers on in the order they were asked. */
	readonly #describer: HoldDescriber;
	/** The held calls their plugins may still withdraw. */
	readonly #withdrawals = new Withdrawals((call) => this.#forget(call));
	/**
	 * Called with the held actions that remain when a plugin's withdrawal removed one from them,
	 * for whoever keeps them across a restart to keep the smaller set.
	 */
	onHeldChange: ((held: PendingConfirmation | undefined) => void) | undefined;

	/**
	 * `holds` decides which calls wait for the owner. With a workspace, the session has a shell,
	 * and its writes outside the workspace and the context's scratch dir are held too.
	 * `fileRoot` is the session's working directory, where a card resolves relative file paths;
	 * it defaults to the workspace. A session the runner serves (`context.runner`) has its files
	 * in the runner, so its cards name them without a size. A hold that looks things up gets `describeTimeoutMs` to answer
	 * (`HOLD_DESCRIBE_TIMEOUT_MS` by default) before its call is held under a generic description.
	 * `nameOf` gives the name of a principal a call names as an approver, which the text a speaker
	 * who cannot approve it is given lists.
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
		this.#pending = pending;
		this.#context = context;
	}

	/** Held actions awaiting the owner's answer; expired ones count as none. */
	pending(now = new Date()): PendingConfirmation | undefined {
		return unexpired(this.#pending, now);
	}

	/**
	 * The held calls a message from `speaker` may release: all of them, except those that named
	 * approvers the speaker is neither among nor an owner of, which stay held whoever else asked for
	 * them to run. Undefined when there are none.
	 */
	releasable(speaker?: SpeakerRef): PendingConfirmation | undefined {
		const pending = this.pending();
		if (!pending) return undefined;
		const calls = pending.calls.filter((call) =>
			mayApproveNamed(speaker, call),
		);
		return calls.length === pending.calls.length
			? pending
			: { ...pending, calls };
	}

	/**
	 * `addressee` is who the turn is for; without one, the owner. `speaker` is who spoke the turn,
	 * recorded with what it holds by their id and principal; without one, only the owners may
	 * approve them. A task handoff is not an answer: it leaves a pending batch alone.
	 * When `confirmed` is true, the speaker's message approved the held calls, and they are
	 * the approver the calls' `run` sees; a call that named approvers is released only when the
	 * speaker is one of them or an owner, and otherwise stays held. `isPrivate` says the turn's
	 * conversation is private to its speaker: they alone then answer its cards. `auto` may approve
	 * a call without a card (yolo mode). `byMessage`: a person's message started the turn.
	 */
	beginTurn(
		selectionId: string,
		confirmed: boolean | "task-handoff",
		addressee?: OwnerIdentity,
		speaker?: SpeakerRef,
		isPrivate = false,
		auto?: AutoApprover,
		byMessage = false,
	): void {
		this.#selectionId = selectionId;
		this.#speaker = speaker;
		const handoff = confirmed === "task-handoff";
		this.#lateSpender = byMessage && !handoff ? speaker : undefined;
		this.#private = isPrivate;
		this.#auto = handoff ? undefined : auto;
		this.#addressee = addressee ?? this.#owner;
		const by = approverOf(speaker);
		const held = this.pending();
		this.#preserving = handoff && held !== undefined;
		const released = confirmed === true ? this.releasable(speaker) : undefined;
		this.#approved = (released?.calls ?? []).map((call) => ({
			call,
			...(by ? { by } : {}),
		}));
		const kept = (held?.calls ?? []).filter(
			(call) =>
				handoff || (confirmed === true && !released?.calls.includes(call)),
		);
		this.#pending =
			held && kept.length > 0 ? { ...held, calls: kept } : undefined;
		this.#kept = this.#pending;
		this.#sweep();
	}

	/** Only the current turn may offer automatic approval, never a queued decision. */
	get automatic() {
		return this.#preserving ? undefined : this.#auto;
	}

	endTurn(): void {
		this.#auto = undefined;
		this.#approved = [];
		this.#grants.clear();
		this.#sweep();
	}

	/** How many held calls a plugin may still withdraw. */
	get watching(): number {
		return this.#withdrawals.size;
	}

	/** Stops watching every call, for a gate that is dropped; a card still open is closed by its own surface. */
	abandon(): void {
		this.#withdrawals.clear();
	}

	/** Ends the watches of calls that nothing keeps and no card can answer. */
	#sweep(): void {
		const kept = (call: HeldCall) =>
			(this.#pending?.calls.some((c) => sameCall(c, call)) ?? false) ||
			this.#approved.some((r) => sameCall(r.call, call)) ||
			this.#late.has(call);
		this.#withdrawals.sweep(kept);
	}

	/** A plugin withdrew `call`: nothing that could run it stays, and what is held is kept anew. */
	#forget(call: HeldCall): void {
		this.#approved = this.#approved.filter((r) => !sameCall(r.call, call));
		this.#late.drop(call);
		const pending = this.#pending;
		if (!pending?.calls.some((c) => sameCall(c, call))) return;
		// In place, so a partial release's kept set stays the object `remembered` compares.
		pending.calls = pending.calls.filter((c) => !sameCall(c, call));
		if (pending.calls.length === 0) {
			this.#pending = undefined;
			if (this.#kept === pending) this.#kept = undefined;
		}
		this.onHeldChange?.(this.pending());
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
		const needing = this.#needing(tool, input);
		if (!needing || !("held" in needing)) return undefined;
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

	/**
	 * `review`, plus whether a card's approval released the call, so its result can say so:
	 * the card's own message is shown to the person, never to the model. When a hold refuses the
	 * call, `refused` says how, for the turn's progress to report beside the failed result.
	 * With `turn`, a hold that looks things up as the turn's speaker is waited for before any card
	 * opens, and a turn that stops meanwhile opens none. The tool's JSON Schema, as `parameters`,
	 * has the card show the call as fields.
	 */
	async decide(
		tool: string,
		input: Record<string, unknown>,
		ask?: { prompts: Prompts; asker: string; signal?: AbortSignal },
		turn?: HoldTurn,
		parameters?: unknown,
	): Promise<GateDecision> {
		const found = this.#needingIn(tool, input, turn);
		const needing = isPromise(found) ? await found : found;
		if (needing === STOPPED) return { reason: "The turn was stopped." };
		if (!needing) return {};
		if ("released" in needing) {
			const { by, prompt } = needing.released;
			return {
				...(by ? { approvedBy: by } : {}),
				...(prompt ? { approvedPrompt: prompt } : {}),
			};
		}
		if (this.#preserving) return { reason: PRIOR_HOLD, refused: "held" };
		const call = needing.held;
		const watch = needing.supersede
			? this.#withdrawals.watch(call, needing.supersede)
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
		const auto = turn
			? this.#auto?.(call, { speakerOnly: needing.speakerOnly === true })
			: undefined;
		if (auto) {
			watch?.end();
			return { approvedBy: auto };
		}
		if (!ask) return held("held");
		// In a private conversation only its person answers: a call that names others is not theirs.
		if (this.#private && !mayApproveNamed(this.#speaker, call))
			return held("held");
		const answer = await openGateCard(
			ask,
			needing,
			watch,
			parameters,
			this.#fileSizes,
			this.#tiers,
			this.#late,
		);
		return gateCardDecision(answer, needing, watch, {
			isPrivate: this.#private,
			speaker: this.#speaker,
			addressee: this.#addressee,
			held,
		});
	}

	/** What a call needs when a rule holds it; undefined when none does. */
	#needing(tool: string, input: Record<string, unknown>): Needing | undefined {
		const action = this.#holds(tool, input, this.#context);
		if (!action) return this.#ranUnheld(tool, input);
		const classes = this.#holds.classesOf?.(tool, input, this.#context);
		return this.#unlessApproved(tool, input, { action, classes });
	}

	/**
	 * `#needing` inside a turn, where a hold may look things up first: the call when it needs the
	 * owner's confirmation, or `STOPPED` when the turn stopped while its description was awaited.
	 * It answers at once when every hold asked does and no earlier call is still being described.
	 */
	#needingIn(
		tool: string,
		input: Record<string, unknown>,
		turn: HoldTurn | undefined,
	):
		| Needing
		| undefined
		| typeof STOPPED
		| Promise<Needing | undefined | typeof STOPPED> {
		if (!turn || !this.#holds.inTurn) return this.#needing(tool, input);
		return this.#describer.describe(tool, input, turn, (judged) => {
			if (judged === STOPPED) return STOPPED;
			return judged
				? this.#unlessApproved(tool, input, judged)
				: this.#ranUnheld(tool, input);
		});
	}

	/** A call no hold stops runs as the one a late approval was for, so that approval is spent. */
	#ranUnheld(tool: string, input: Record<string, unknown>): undefined {
		this.#late.drop({ tool, input: canonicalJson(input) });
		return undefined;
	}

	/**
	 * The call for a description, unless an approval releases it, which that approval then spends
	 * and whose approver the release names.
	 */
	#unlessApproved(
		tool: string,
		input: Record<string, unknown>,
		judged: Judgment,
	): Needing {
		const tier = this.#holds.approvalTier?.(tool, input, this.#context);
		const call = heldCall(tool, input, judged, tier);
		// A plugin that already withdrew the call lets no approval of it release it.
		const spent = judged.supersede?.aborted
			? undefined
			: (spendApproval([this.#approved], call) ??
				this.#late.spend(call, this.#lateSpender));
		if (spent) {
			this.#withdrawals.endCall(spent.call);
			return { released: spent };
		}
		return {
			held: call,
			...(judged.copy ? { copy: judged.copy } : {}),
			...(judged.supersede ? { supersede: judged.supersede } : {}),
			...(judged.speakerOnly ? { speakerOnly: judged.speakerOnly } : {}),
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

	/**
	 * `#record` for a call that names approvers the speaker is not among: the text then lists who
	 * may approve it, which looks their names up first.
	 */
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
		const selectionId = this.#selectionId;
		if (selectionId === undefined)
			throw new Error("a call was held outside a turn");
		this.#pending = remembered(
			this.#pending,
			this.#kept,
			selectionId,
			this.#speaker,
			call,
		);
		this.#kept = undefined;
	}
}
