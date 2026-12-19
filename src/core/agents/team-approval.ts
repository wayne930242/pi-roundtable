import type { PendingConfirmation } from "../domain/conversation.ts";
import { type Speaker, tierAtLeast } from "../identity/speakers.ts";
import { mayApproveNamed } from "../runtime/extensions/held-calls.ts";
import {
	mayConfirmSpeakerHolds,
	speakerOnly,
} from "../runtime/extensions/original-speaker.ts";
import type { ToolTiers } from "../runtime/tool-tiers.ts";

/**
 * A judge answers for the entire batch. Check personal holds first, then the ordinary owner,
 * named and historical speaker-id rules on the remaining calls.
 */
export function mayApprove(
	tiers: ToolTiers,
	speaker: Speaker,
	pending: PendingConfirmation,
	runnerMinTier?: Speaker["tier"],
): boolean {
	if (!mayConfirmSpeakerHolds(pending, speaker, tiers, runnerMinTier))
		return false;
	const theirs =
		pending.principalId !== undefined
			? speaker.principalId === pending.principalId
			: speaker.id === pending.speakerId;
	// Nothing held names an approver to go by: only the owners and the speaker whose turn held it.
	if (pending.calls.length === 0) return speaker.tier === "owner" || theirs;
	return pending.calls.every(
		(call) =>
			speakerOnly(call) ||
			((speaker.tier === "owner" ||
				(call.approverIds ? mayApproveNamed(speaker, call) : theirs)) &&
				tiers.allows(speaker.tier, call.tool) &&
				(!call.minTier || tierAtLeast(speaker.tier, call.minTier))),
	);
}
