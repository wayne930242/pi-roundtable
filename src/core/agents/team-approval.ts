import type { PendingConfirmation } from "../domain/conversation.ts";
import type { Speaker } from "../identity/speakers.ts";
import { ordinaryAudience } from "../runtime/extensions/held-batch.ts";
import { mayConfirmSpeakerHolds } from "../runtime/extensions/original-speaker.ts";
import type { ToolTiers } from "../runtime/tool-tiers.ts";

/** The judge answers for the entire projected batch, including all ordinary calls or none. */
export function mayApprove(
	tiers: ToolTiers,
	speaker: Speaker,
	pending: PendingConfirmation,
	runnerMinTier?: Speaker["tier"],
): boolean {
	return (
		mayConfirmSpeakerHolds(pending, speaker, tiers, runnerMinTier) &&
		ordinaryAudience(pending, speaker, tiers)
	);
}
