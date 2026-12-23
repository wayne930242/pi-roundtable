import type { HeldCall } from "../../domain/conversation.ts";
import type { LateAnswer } from "../../interactions/prompts.ts";
import { notifyDeclined, type Release } from "./gate-refusals.ts";
import { repeatedInput } from "./held-calls.ts";
import { acceptsCard } from "./original-speaker.ts";
import type { Watch } from "./withdrawals.ts";

/**
 * What a card answered after its turn stopped waiting comes to: the text of the turn that tells
 * the model, and, for an approval that stands, the release that lets the identical call run once
 * in whichever turn makes it next. Undefined when the answer changes nothing: a question's, a
 * card its plugin withdrew, or an approval by someone the call does not name. A card declined
 * tells the plugin through `onDeclined`.
 */
export function lateOutcome(
	call: HeldCall,
	late: LateAnswer,
	watch: Watch | undefined,
	requester: string | undefined,
	onDeclined?: () => void | Promise<void>,
): { text: string; release?: Release } | undefined {
	// A card the plugin withdrew answers nothing, whatever a surface that kept it open reports.
	if (watch?.withdrawn || late.kind !== "approval") return undefined;
	if (watch) watch.card = false;
	if (late.approved && !acceptsCard(call, late.approvedBy, requester))
		return undefined;
	if (!late.approved) {
		watch?.end();
		notifyDeclined(onDeclined);
		return {
			text: `(${late.by} declined on its card the action you were waiting on: it would ${call.action}. It did not run; do not make the call again. Go on without it, or ask what ${late.by} wants instead.)`,
		};
	}
	return {
		text: `(${late.by} approved on its card the action you were waiting on: it would ${call.action}. Make this call now with exactly this input, and it runs once; then report its result.)\n- ${call.tool} ${repeatedInput(call)}`,
		release: {
			call,
			requester,
			...(late.approvedBy ? { by: late.approvedBy } : {}),
			...(late.prompt ? { prompt: late.prompt } : {}),
		},
	};
}
