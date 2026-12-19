import type {
	HeldCall,
	PendingConfirmation,
} from "../../domain/conversation.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import {
	type Speaker,
	TIERS,
	type Tier,
	tierAtLeast,
} from "../../identity/speakers.ts";
import type { ApprovedBy } from "../../interactions/prompts.ts";
import { RUNNER_SHELL_RULE, shellClassOf } from "../../runner/runner-holds.ts";
import { runnerTiers } from "../../runner/runner-tiers.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import type { Release, SpeakerRef } from "./gate-refusals.ts";
import { mayApproveNamed, namedApprover, sameCall } from "./held-calls.ts";

export function runnerHold(classes?: readonly string[]): boolean {
	return (
		classes?.some(
			(id) => id === RUNNER_SHELL_RULE || shellClassOf(id) !== undefined,
		) === true
	);
}

/** Only old runner calls are ambiguous. No other historical class changes audience. */
export function speakerOnly(call: HeldCall): boolean {
	return (
		call.speakerOnly === true ||
		(call.speakerOnly !== false && runnerHold(call.holdClasses))
	);
}

export function requesterOf(
	call: HeldCall,
	batch?: string,
): string | undefined {
	return call.originalPrincipalId === undefined
		? batch
		: (call.originalPrincipalId ?? undefined);
}

/** Retain object identity: the plugin's withdrawal watch belongs to this exact call. */
export function pinRequester(call: HeldCall, batch?: string): HeldCall {
	if (call.originalPrincipalId === undefined)
		call.originalPrincipalId = batch ?? null;
	return call;
}

function original(
	requester: string | undefined,
	principal: string | undefined,
): boolean {
	return (
		!!requester?.trim() &&
		requester !== SYSTEM_PRINCIPAL &&
		requester === principal
	);
}

function eligible(
	speaker: SpeakerRef,
	call: HeldCall,
	tiers?: Pick<ToolTiers, "allows">,
): boolean {
	return (
		!!speaker.tier &&
		TIERS.includes(speaker.tier) &&
		(!tiers || tiers.allows(speaker.tier, call.tool)) &&
		(!call.minTier || tierAtLeast(speaker.tier, call.minTier)) &&
		mayApproveNamed(speaker, call)
	);
}

/** The gate still checks the ordinary named audience even for a host-supplied confirmation. */
export function mayRelease(
	call: HeldCall,
	batch: string | undefined,
	speaker: SpeakerRef | undefined,
	tiers?: Pick<ToolTiers, "allows">,
): boolean {
	if (!speakerOnly(call)) return mayApproveNamed(speaker, call);
	return (
		!!speaker &&
		original(requesterOf(call, batch), speaker.principalId) &&
		eligible(speaker, call, tiers)
	);
}

/** Before asking a text judge, check the speaker-only subset. Ordinary approvals keep the caller's policy. */
export function mayConfirmSpeakerHolds(
	pending: PendingConfirmation,
	speaker: Speaker,
	tiers: ToolTiers,
	runnerMinTier?: Tier,
): boolean {
	return pending.calls.every(
		(call) =>
			!speakerOnly(call) ||
			mayRelease(
				call,
				pending.principalId,
				speaker,
				runnerMinTier && runnerHold(call.holdClasses)
					? runnerTiers(tiers, runnerMinTier)
					: tiers,
			),
	);
}

/** A rejected replay cannot ask for another person's card or turn into an automatic approval. */
export function reservedForAnother(
	pending: PendingConfirmation | undefined,
	current: HeldCall,
	speaker: SpeakerRef | undefined,
	tiers?: ToolTiers,
): boolean {
	return (
		pending?.calls.some(
			(call) =>
				sameCall(call, current) &&
				speakerOnly(call) &&
				!mayRelease(call, pending.principalId, speaker, tiers),
		) === true
	);
}

/** A personal card needs the surface's actual answerer. A private scope is not a press. */
export function acceptsCard(
	call: HeldCall,
	by: ApprovedBy | undefined,
	requester?: string,
): boolean {
	return (
		namedApprover(call, by) &&
		(!speakerOnly(call) || (original(requester, by?.principalId) && !by?.auto))
	);
}

/** Recheck both policies: an old grant cannot acquire a different requester on replay. */
export function maySpendPersonal(
	release: Release,
	current: HeldCall,
	speaker: SpeakerRef | undefined,
	tiers?: ToolTiers,
): boolean {
	if (!speakerOnly(release.call) && !speakerOnly(current)) return true;
	return (
		!!speaker &&
		original(release.requester, speaker.principalId) &&
		original(release.requester, release.by?.principalId) &&
		!release.by?.auto &&
		eligible(speaker, release.call, tiers) &&
		eligible(speaker, current, tiers)
	);
}
