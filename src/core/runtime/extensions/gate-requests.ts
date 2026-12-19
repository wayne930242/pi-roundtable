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
	subset,
	unexpired,
} from "./held-batch.ts";
import { CONFIRMATION_TTL_MS, sameCall, spendApproval } from "./held-calls.ts";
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
		this.#tiers = tiers;
		this.#changed = changed;
	}

	pending(now?: Date) {
		return unexpired(this.#pending, now);
	}

	releasable(speaker?: SpeakerRef, judged?: readonly Key[]) {
		const batch = this.pending();
		if (!batch) return;
		const calls = confirmableCalls(batch, speaker, this.#tiers).filter(
			(call) =>
				(!judged || judged.some((key) => sameCall(call, key))) &&
				mayRelease(call, batch.principalId, speaker, this.#tiers),
		);
		return subset(batch, calls);
	}

	begin(
		confirmed: boolean | "task-handoff",
		speaker?: SpeakerRef,
		judged?: readonly Key[],
	) {
		const held = this.pending();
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
		this.#approved = [];
		this.#sweep();
	}

	abandon() {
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
		const call = this.reservation(key);
		return (
			!!call &&
			!mayRelease(call, this.#pending?.principalId, speaker, this.#tiers)
		);
	}

	/** The requester may ask on a real card again. Keep the original clock, audience and withdrawal signal. */
	retry(
		old: HeldCall,
		call: HeldCall,
		speaker: SpeakerRef | undefined,
	): boolean {
		if (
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
