import { isDeepStrictEqual } from "node:util";
import type {
	HeldCall,
	PendingConfirmation,
} from "../../domain/conversation.ts";
import { higherTier } from "../../plugin-api/holds.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import { approverOf, type Release, type SpeakerRef } from "./gate-refusals.ts";
import {
	confirmableCalls,
	remembered,
	reservedForAnother,
	subset,
	unexpired,
} from "./held-batch.ts";
import {
	CONFIRMATION_TTL_MS,
	canonicalJson,
	sameCall,
	spendApproval,
} from "./held-calls.ts";
import { LateReleases } from "./late-releases.ts";
import {
	knownRequester,
	mayRelease,
	maySpendPersonal,
	requesterOf,
	speakerOnly,
} from "./original-speaker.ts";
import { type Watch, Withdrawals } from "./withdrawals.ts";

type Key = Pick<HeldCall, "tool" | "input">;

/** One conversation's durable holds, plus the single-use approvals that never leave its gate. */
export class GateRequests {
	#pending: PendingConfirmation | undefined;
	#retained = false;
	#approved: Release[] = [];
	#cards = new WeakSet<HeldCall>();
	readonly #late = new LateReleases();
	/** Only cards loaded without their surface need recovery. Never infer a press from storage. */
	readonly #restored = new WeakSet<HeldCall>();
	readonly #proofs = new Set<string>();
	#starting: HeldCall[] = [];
	#direct: AbortController | undefined;
	readonly withdrawals = new Withdrawals((call) => this.#forget(call));
	readonly #tiers: ToolTiers | undefined;
	readonly #changed: (held: PendingConfirmation | undefined) => void;

	constructor(
		pending: PendingConfirmation | undefined,
		tiers: ToolTiers | undefined,
		changed: (held: PendingConfirmation | undefined) => void,
	) {
		// Pinning retained calls must not change another gate or the store's snapshot.
		this.#pending = pending && structuredClone(pending);
		for (const call of this.#pending?.calls ?? [])
			if (call.awaitingCard && speakerOnly(call)) this.#restored.add(call);
		this.#tiers = tiers;
		this.#changed = changed;
	}

	pending(now?: Date) {
		return unexpired(this.#pending, now);
	}

	releasable(speaker?: SpeakerRef, judged?: readonly HeldCall[]) {
		const batch = this.pending();
		if (!batch) return;
		const calls = confirmableCalls(batch, speaker, this.#tiers).filter(
			(call) =>
				(!judged ||
					judged.some((candidate) => isDeepStrictEqual(call, candidate))) &&
				mayRelease(call, batch.principalId, speaker, this.#tiers),
		);
		return subset(batch, calls);
	}

	begin(
		confirmed: boolean | "task-handoff",
		speaker?: SpeakerRef,
		judged?: readonly HeldCall[],
		byMessage = false,
	) {
		this.#direct?.abort();
		const held = this.pending();
		// A parallel call must not become unheld when the first consumes the card.
		this.#starting = held?.calls.filter((c) => this.#restored.has(c)) ?? [];
		this.#direct =
			byMessage && confirmed === false && this.#starting.length
				? new AbortController()
				: undefined;
		const by = approverOf(speaker);
		const released =
			confirmed === true ? this.releasable(speaker, judged) : undefined;
		this.#approved = (released?.calls ?? []).map((call) => ({
			call,
			requester: requesterOf(call, held?.principalId),
			...(by && { by }),
			...(speakerOnly(call) &&
				held && {
					until:
						(call.personalHold?.heldAt ?? held.heldAt.getTime()) +
						CONFIRMATION_TTL_MS,
				}),
		}));
		const kept = (held?.calls ?? []).filter(
			(call) =>
				confirmed === "task-handoff" ||
				this.#restored.has(call) ||
				(confirmed === true
					? !released?.calls.includes(call)
					: speakerOnly(call) &&
						knownRequester(requesterOf(call, held?.principalId))),
		);
		this.#pending = held && kept.length ? subset(held, kept) : undefined;
		this.#retained = !!this.#pending;
		this.#sweep();
	}

	end() {
		this.#direct?.abort();
		this.#approved = [];
		this.#sweep();
	}

	abandon() {
		this.#direct?.abort();
		this.#cards = new WeakSet();
		this.withdrawals.clear();
	}

	remember(
		call: HeldCall,
		selectionId: string | undefined,
		speaker: SpeakerRef | undefined,
	) {
		if (selectionId === undefined)
			throw new Error("a call was held outside a turn");
		this.#pending = remembered(
			this.pending(),
			this.#retained,
			selectionId,
			speaker,
			call,
		);
		if (!speakerOnly(call)) this.#retained = false;
	}

	reservation(key: Key): HeldCall | undefined {
		return this.pending()?.calls.find(
			(c) => speakerOnly(c) && sameCall(c, key),
		);
	}

	reservedForAnother(key: Key, speaker: SpeakerRef | undefined): boolean {
		return reservedForAnother(this.pending(), key, speaker, this.#tiers);
	}

	/** Pin the starting call, even when a lookup, press or withdrawal consumes it mid-turn. */
	recovery(tool: string, input: Record<string, unknown>) {
		if (!this.#starting.length) return;
		const key = { tool, input: canonicalJson(input) };
		const call = this.#starting.find((c) => sameCall(c, key));
		if (call) return { call, signal: this.#direct?.signal };
	}

	/** Reattach only to the existing request. Never recreate it with this turn's selection or clock. */
	reopen(call: HeldCall) {
		if (
			!call.awaitingCard ||
			this.reservation(call) !== call ||
			this.#cards.has(call)
		)
			return false;
		this.#cards.add(call);
		return true;
	}

	claimProof(prompt: string | undefined) {
		if (!prompt?.trim() || this.#proofs.has(prompt)) return false;
		this.#proofs.add(prompt);
		return true;
	}

	/** The requester may ask on a real card again. Keep the original clock, audience and withdrawal signal. */
	retry(
		old: HeldCall,
		call: HeldCall,
		speaker: SpeakerRef | undefined,
	): boolean {
		if (
			this.reservation(old) !== old ||
			this.#cards.has(old) ||
			this.#late.has(old) ||
			!mayRelease(old, this.#pending?.principalId, speaker, this.#tiers) ||
			!mayRelease(
				{ ...call, speakerOnly: true },
				speaker?.principalId,
				speaker,
				this.#tiers,
			)
		)
			return false;
		old.action = call.action;
		old.minTier = higherTier(old.minTier, call.minTier);
		const names = call.approverIds;
		if (names)
			old.approverIds =
				old.approverIds?.filter((id) => names.includes(id)) ?? names;
		return true;
	}

	/** Leave an interrupted personal card reserved, just as after a restart. */
	detachCard(call: HeldCall, watch?: Watch) {
		if (!speakerOnly(call)) return watch?.end();
		this.#cards.delete(call);
		if (watch) watch.card = false;
	}

	closeCard(call: HeldCall, keep: boolean) {
		this.#cards.delete(call);
		delete call.awaitingCard;
		if (!keep) {
			this.withdrawals.endCall(call);
			this.#forget(call, false);
		}
	}

	waitOnCard(
		call: HeldCall,
		selectionId: string | undefined,
		speaker: SpeakerRef | undefined,
	) {
		this.remember(call, selectionId, speaker);
		call.awaitingCard = true;
		this.#cards.add(call);
	}

	/** A callback belongs to one open card, never to a later call with the same arguments. */
	answerable(call: HeldCall) {
		return this.#cards.has(call) && !!this.pending()?.calls.includes(call);
	}

	answered(call: HeldCall, release?: Release) {
		if (speakerOnly(call)) {
			this.#cards.delete(call);
			if (!release) this.#forget(call);
		}
		if (release) this.#late.add(release);
	}

	spend(
		call: HeldCall,
		speaker: SpeakerRef | undefined,
		lateSpeaker: SpeakerRef | undefined,
	): Release | undefined {
		const reserved = this.reservation(call);
		const allowed = (r: Release) =>
			(!reserved || reserved === r.call) &&
			(!r.call.awaitingCard || r.call === reserved) &&
			(r.until === undefined || Date.now() < r.until) &&
			maySpendPersonal(r, call, speaker, this.#tiers);
		const spent =
			spendApproval([this.#approved], call, allowed) ??
			this.#late.spend(call, lateSpeaker, allowed);
		if (spent) {
			this.withdrawals.endCall(spent.call);
			if (reserved) this.#forget(reserved);
		}
		return spent;
	}

	ranUnheld(call: Key) {
		this.#late.drop(call);
	}

	#sweep() {
		const pending = this.pending();
		this.withdrawals.sweep(
			(call) =>
				!!pending?.calls.includes(call) ||
				this.#approved.some((r) => r.call === call) ||
				this.#late.has(call),
		);
	}

	#forget(call: HeldCall, notify = true) {
		this.#cards.delete(call);
		this.withdrawals.endCall(call);
		this.#approved = this.#approved.filter((r) => !sameCall(r.call, call));
		const held = this.#pending;
		if (!held?.calls.includes(call)) {
			if (!speakerOnly(call)) this.#late.drop(call);
			return;
		}
		this.#late.drop(call);
		const kept = held.calls.filter((c) => c !== call);
		this.#pending = kept.length ? subset(held, kept) : undefined;
		if (notify) this.#changed(this.pending());
	}
}
