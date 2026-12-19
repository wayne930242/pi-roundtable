import type { HeldCall } from "../../domain/conversation.ts";
import { messages } from "../../i18n/index.ts";
import type { OwnerIdentity } from "../../identity/owner-identity.ts";
import type { Prompts } from "../../interactions/prompts.ts";
import { higherTier } from "../../plugin-api/holds.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import {
	approvalCardSized,
	approvalDetailsSized,
	type FileSizeOf,
} from "./approval-card.ts";
import { askOnCard, type CardAnswer } from "./card-ask.ts";
import {
	approverOf,
	awaitingText,
	declinedRefusal,
	type GateDecision,
	type Needing,
	type SpeakerRef,
	withdrawn,
} from "./gate-refusals.ts";
import type { GateRequests } from "./gate-requests.ts";
import type { HoldTurn } from "./hold-lookups.ts";
import { lateOutcome } from "./late-answer.ts";
import { acceptsCard, mayRelease, speakerOnly } from "./original-speaker.ts";
import type { Watch } from "./withdrawals.ts";

type Held = Extract<Needing, { held: HeldCall }>;

/** Without a request store, the card can only answer in this turn: no pending or late release. */
export function openGateCard(
	ask: { prompts: Prompts; asker: string; signal?: AbortSignal },
	needing: Held,
	watch: Watch | undefined,
	parameters: unknown,
	sizeOf: FileSizeOf,
	tiers: ToolTiers | undefined,
	requests: GateRequests | undefined,
	speaker: SpeakerRef | undefined,
	recovery?: {
		acceptLate(prompt: string | undefined, approved: boolean): boolean;
	},
): Promise<CardAnswer & { requester?: string }> {
	const call = needing.held;
	const requester = mayRelease(call, speaker?.principalId, speaker, tiers)
		? speaker?.principalId
		: undefined;
	let pending = false;
	const minTier = higherTier(tiers?.minTier(call.tool), call.minTier);
	const result = askOnCard(ask.prompts, {
		title: messages().confirmTitle(ask.asker),
		message: approvalCardSized(call, sizeOf, {}, parameters),
		signal: ask.signal,
		minTier,
		retainOnFailure: !!recovery,
		wait: requests && {
			// A late answer on the card: the text of the turn that tells the model, and the release it earned.
			late: (late) => {
				if (speakerOnly(call)) {
					if (
						!pending ||
						!requests.answerable(call) ||
						late.kind !== "approval" ||
						!acceptsCard(call, late.approvedBy, requester) ||
						(recovery && !recovery.acceptLate(late.prompt, late.approved))
					)
						return;
				} else if (requests.reservation(call)) return;
				const outcome = lateOutcome(
					call,
					late,
					watch,
					requester,
					needing.onDeclined,
				);
				if (outcome) {
					pending = false;
					requests.answered(call, outcome.release);
				}
				return outcome?.text;
			},
		},
		details: approvalDetailsSized(call, sizeOf, needing.copy),
		approvers: call.approverIds,
		speakerOnly: speakerOnly(call),
		watch,
	});
	return result.then((answer) => {
		pending = answer.answer === "pending";
		// A pending personal card is now watched through the durable call, including its deadline.
		if (pending && speakerOnly(call)) {
			if (watch) watch.card = false;
			// A restart must not lower the tier shown on the original card.
			if (minTier) call.minTier = minTier;
		}
		return { ...answer, requester };
	});
}

/** Keep the original card and its watch paired through presentation and the post-answer fence. */
export async function presentGateCard(
	ask: Parameters<typeof openGateCard>[0],
	needing: Held,
	watch: Watch | undefined,
	context: Parameters<typeof gateCardDecision>[3] & {
		requests: GateRequests;
		selectionId?: string;
		tiers?: ToolTiers;
		sizeOf: FileSizeOf;
		parameters: unknown;
		prior: boolean;
		current(): boolean;
		available?: HoldTurn["available"];
	},
) {
	const { requests, speaker, prior, current, available } = context;
	const call = needing.held;
	const personal = speakerOnly(call);
	if (personal) requests.waitOnCard(call, context.selectionId, speaker);
	let answer: Awaited<ReturnType<typeof openGateCard>>;
	try {
		answer = await openGateCard(
			ask,
			needing,
			watch,
			context.parameters,
			context.sizeOf,
			context.tiers,
			requests,
			speaker,
		);
	} catch (error) {
		if (!current()) requests.detachCard(call, watch);
		else if (personal) requests.closeCard(call, prior);
		throw error;
	}
	if (available && !(await available())) {
		requests.detachCard(call, watch);
		return { reason: "The held operation is unavailable. It did not run." };
	}
	// A card from a stopped turn cannot grant or append under a handoff's speaker.
	if (!current()) {
		if (answer.answer !== "pending") requests.detachCard(call, watch);
		return { reason: "The turn was stopped." };
	}
	if (personal && !requests.answerable(call)) {
		watch?.end();
		return watch?.withdrawn
			? withdrawn(call)
			: {
					reason: "The request is no longer active. It did not run.",
					refused: "expired" as const,
				};
	}
	const decision = await gateCardDecision(answer, needing, watch, context);
	if (personal && decision.refused !== "pending")
		requests.closeCard(
			call,
			decision.refused === "held" || decision.refused === "expired",
		);
	return decision;
}

/** Interpret the answer against the conversation as it is when the answer arrives. */
export function gateCardDecision(
	{
		answer,
		approvedBy,
		approvedPrompt,
		requester,
	}: CardAnswer & { requester?: string },
	needing: Held,
	watch: Watch | undefined,
	turn: {
		isPrivate: boolean;
		speaker: SpeakerRef | undefined;
		addressee: OwnerIdentity;
		held(refused: "held" | "expired"): Promise<GateDecision>;
	},
): GateDecision | Promise<GateDecision> {
	const call = needing.held;
	// Whatever the card then reports, a call the plugin withdrew is refused, never held again.
	if (answer === "withdrawn" || (watch?.withdrawn && answer !== "approved"))
		return withdrawn(call);
	if (answer === "approved") {
		// A private conversation's answer to a call that names approvers is its person's, whom a surface need not name.
		const by =
			approvedBy ??
			(turn.isPrivate && call.approverIds && !speakerOnly(call)
				? approverOf(turn.speaker)
				: undefined);
		if (!acceptsCard(call, by, requester)) return turn.held("held");
		watch?.end();
		return {
			approvedOnCard: true,
			...(by ? { approvedBy: by } : {}),
			...(approvedPrompt ? { approvedPrompt } : {}),
		};
	}
	if (answer === "pending")
		return {
			reason: awaitingText(turn.addressee, call),
			refused: "pending",
		};
	if (answer === "declined")
		return declinedRefusal(turn.addressee, call, watch, needing.onDeclined);
	if (answer === "cancelled") {
		watch?.end();
		return { reason: "The turn was stopped." };
	}
	// No card was shown, or it went unanswered: the call is held for a message, and stays withdrawable.
	return turn.held(answer === "unavailable" ? "held" : "expired");
}
