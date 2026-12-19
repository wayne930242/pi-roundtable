import type {
	HeldCall,
	PendingConfirmation,
} from "../../domain/conversation.ts";
import {
	type Speaker,
	type Tier,
	tierAtLeast,
} from "../../identity/speakers.ts";
import { runnerTiers } from "../../runner/runner-tiers.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import type { SpeakerRef } from "./gate-refusals.ts";
import {
	CONFIRMATION_TTL_MS,
	mayApproveNamed,
	sameCall,
} from "./held-calls.ts";
import {
	mayRelease,
	pinRequester,
	requesterOf,
	runnerHold,
	speakerOnly,
} from "./original-speaker.ts";

/** A filtered batch must not carry the last contributor's identity into someone else's judge. */
export function subset(
	pending: PendingConfirmation,
	calls: HeldCall[],
): PendingConfirmation {
	const last = calls.at(-1);
	// The header is still authoritative for every unpinned call, regardless of array order.
	if (!last || calls.some((call) => call.originalPrincipalId === undefined))
		return { ...pending, calls };
	const principalId = requesterOf(last, pending.principalId);
	const origin = calls.every((call) => call.personalHold)
		? last.personalHold
		: undefined;
	if (!origin && principalId === pending.principalId)
		return { ...pending, calls };
	return {
		selectionId: origin?.selectionId ?? pending.selectionId,
		heldAt: origin ? new Date(origin.heldAt) : pending.heldAt,
		...(origin?.speakerId !== undefined && { speakerId: origin.speakerId }),
		...(principalId !== undefined && { principalId }),
		calls,
	};
}

export function unexpired(
	pending: PendingConfirmation | undefined,
	now = new Date(),
): PendingConfirmation | undefined {
	if (!pending) return;
	const batch = pending.heldAt.getTime();
	const time = now.getTime();
	const calls = pending.calls.filter((call) =>
		speakerOnly(call)
			? time - (call.personalHold?.heldAt ?? batch) < CONFIRMATION_TTL_MS
			: time - batch <= CONFIRMATION_TTL_MS,
	);
	if (
		!calls.length &&
		(pending.calls.length || time - batch > CONFIRMATION_TTL_MS)
	)
		return;
	return calls.length === pending.calls.length
		? pending
		: subset(pending, calls);
}

/** The ordinary batch remains indivisible. A personal request must not lend its speaker an ordinary call. */
export function ordinaryAudience(
	pending: PendingConfirmation,
	speaker: SpeakerRef,
	tiers?: ToolTiers,
): boolean {
	const theirs =
		pending.principalId !== undefined
			? speaker.principalId === pending.principalId
			: speaker.id === pending.speakerId;
	if (!pending.calls.length) return speaker.tier === "owner" || theirs;
	return pending.calls.every(
		(call) =>
			speakerOnly(call) ||
			((speaker.tier === "owner" ||
				(call.approverIds
					? mayApproveNamed(speaker, call)
					: call.originalPrincipalId === undefined
						? theirs
						: call.originalPrincipalId === speaker.principalId)) &&
				!!speaker.tier &&
				(!tiers || tiers.allows(speaker.tier, call.tool)) &&
				(!call.minTier || tierAtLeast(speaker.tier, call.minTier))),
	);
}

/** Project before judging a reply. Ordinary-only batches keep the host's existing approval policy. */
export function confirmationForSpeaker(
	pending: PendingConfirmation,
	speaker: Speaker,
	tiers: ToolTiers,
	runnerMinTier?: Tier,
): PendingConfirmation | undefined {
	const calls = confirmableCalls(pending, speaker, tiers, runnerMinTier);
	return calls.length || !pending.calls.length
		? subset(pending, calls)
		: undefined;
}

/** A legacy snapshot can contain more than one request for the same operation. */
export function reservedForAnother(
	batch: PendingConfirmation | undefined,
	key: Pick<HeldCall, "tool" | "input">,
	speaker: SpeakerRef | undefined,
	tiers?: ToolTiers,
	runnerMinTier?: Tier,
) {
	return (
		batch?.calls.some(
			(call) =>
				speakerOnly(call) &&
				sameCall(call, key) &&
				!mayRelease(
					call,
					batch.principalId,
					speaker,
					tiers && runnerMinTier && runnerHold(call.holdClasses)
						? runnerTiers(tiers, runnerMinTier)
						: tiers,
				),
		) === true
	);
}

/** Ordinary calls from one requester still need a single eligible judge. Other people's cannot join them. */
export function confirmableCalls(
	pending: PendingConfirmation,
	speaker: SpeakerRef | undefined,
	tiers?: ToolTiers,
	runnerMinTier?: Tier,
): HeldCall[] {
	if (
		!pending.calls.some(
			(c) =>
				speakerOnly(c) ||
				(c.originalPrincipalId !== undefined &&
					c.originalPrincipalId !== pending.principalId),
		)
	)
		return pending.calls;
	const groups = Map.groupBy(
		pending.calls.filter((c) => !speakerOnly(c)),
		(call) => requesterOf(call, pending.principalId),
	);
	const ordinary = new Set<HeldCall>();
	for (const calls of groups.values()) {
		if (speaker && ordinaryAudience({ ...pending, calls }, speaker, tiers))
			for (const call of calls) ordinary.add(call);
	}
	return pending.calls.filter(
		(call) =>
			(speakerOnly(call) ? !call.awaitingCard : ordinary.has(call)) &&
			!reservedForAnother(pending, call, speaker, tiers, runnerMinTier),
	);
}

function pin(call: HeldCall, batch: PendingConfirmation): void {
	const principal = requesterOf(call, batch.principalId);
	pinRequester(call, batch.principalId);
	if (speakerOnly(call))
		call.personalHold ??= {
			heldAt: batch.heldAt.getTime(),
			selectionId: batch.selectionId,
			...(principal === batch.principalId &&
				batch.speakerId !== undefined && { speakerId: batch.speakerId }),
		};
}

/** Keep the original call object: it owns its withdrawal watch and any pending card callback. */
export function remembered(
	current: PendingConfirmation | undefined,
	retained: boolean,
	selectionId: string,
	speaker: SpeakerRef | undefined,
	call: HeldCall,
): PendingConfirmation {
	if (current?.calls.some((c) => sameCall(c, call))) return current;
	const fresh: PendingConfirmation = {
		selectionId,
		heldAt: new Date(),
		calls: [call],
		...(speaker && { speakerId: speaker.id, principalId: speaker.principalId }),
	};
	if (!current) return fresh;
	// An ordinary call still awaiting approval keeps its batch when a personal call joins it.
	if (speakerOnly(call) && current.calls.some((c) => !speakerOnly(c))) {
		pin(call, fresh);
		return { ...current, calls: [...current.calls, call] };
	}
	if (retained || !current.calls.some((c) => !speakerOnly(c))) {
		for (const previous of current.calls) pin(previous, current);
		return { ...fresh, calls: [...current.calls, call] };
	}
	return { ...current, calls: [...current.calls, call] };
}
