import type { BackgroundTurn } from "../contract/channels.ts";
import type { TurnApproval } from "../contract/surface.ts";
import type { ChannelKey, TurnResult } from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import {
	activeLocale,
	catalogFor,
	type Locale,
	messages,
} from "../i18n/index.ts";
import type { Logger } from "../kernel/log.ts";
import type {
	ManagedOrigin,
	ManagedRef,
} from "../plugin-api/managed-approvals.ts";

export interface ScheduledApproval {
	turnId: string;
	binding: NonNullable<BackgroundTurn["approval"]>;
}

export type ApprovalPlan =
	| { kind: "message"; binding: TurnApproval }
	| ({ kind: "schedule" } & ScheduledApproval)
	| { kind: "task"; origin: ManagedOrigin };

/** A group can return to a seat more than once. Begin at runTurn, never on the shared chain. */
export function beginApproval(plan: ApprovalPlan): ManagedOrigin {
	if (plan.kind === "task") return plan.origin;
	const { producer, proof } = plan.binding;
	const origin = producer.begin(
		plan.kind === "schedule"
			? { turnId: plan.turnId, proof, occasion: plan.binding.occasion }
			: { turnId: crypto.randomUUID(), proof },
	);
	if (!origin) throw new AgentError("Missing approval origin");
	return origin;
}

export interface Publication {
	uncertain: boolean;
	scheduledApprovals?: readonly ManagedRef[];
}

/** Only the settled result counts. A commit error can leave a live sibling: the runtime
 * owns it and its Stop, so neither discard nor retry after attempting publication. */
export async function settleApproval(
	origin: ManagedOrigin,
	result: TurnResult,
	originalReply: boolean,
	logger: Logger,
	channel: ChannelKey,
): Promise<Publication> {
	let uncertain = false;
	try {
		if (!result.ok) origin.discard();
		else await origin.commit();
	} catch (err) {
		uncertain = result.ok;
		logger.warn(
			{ channel, err },
			result.ok ? "approval publication uncertain" : "approval discard failed",
		);
	}
	if (result.ok && originalReply) {
		try {
			return { uncertain, scheduledApprovals: origin.published?.() };
		} catch (err) {
			logger.warn({ channel, err }, "approval locators unavailable");
			uncertain = true;
		}
	}
	return { uncertain };
}

/** Keep the notice out of the model's text, group mentions and turn-end status. */
export function uncertainReply(result: TurnResult, lang?: Locale): TurnResult {
	if (!result.ok) return result;
	const catalog =
		lang && lang !== activeLocale() ? catalogFor(lang) : messages();
	return {
		...result,
		// An unfinished display block at the end of the answer could consume a trailing notice.
		text: [catalog.approvalPublicationUnknown, result.text]
			.filter(Boolean)
			.join("\n\n"),
	};
}
