import type { HeldCall } from "../../domain/conversation.ts";
import { TIERS, type Tier } from "../../identity/speakers.ts";
import { isPromise } from "../../plugin-api/holds.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import type { FileSizeOf } from "./approval-card.ts";
import { openGateCard } from "./gate-card.ts";
import {
	type GateDecision,
	notifyDeclined,
	type SpeakerRef,
} from "./gate-refusals.ts";
import type { GateRequests } from "./gate-requests.ts";
import { canonicalJson } from "./held-calls.ts";
import type { HoldDescriber } from "./hold-describer.ts";
import { type HoldTurn, heldCall, STOPPED } from "./hold-lookups.ts";
import { acceptsCard } from "./original-speaker.ts";

interface RecoveryContext {
	requests: GateRequests;
	speaker: SpeakerRef | undefined;
	tiers: ToolTiers | undefined;
	describer: HoldDescriber;
	sizeOf: FileSizeOf;
	parameters: unknown;
	minTier(): Tier | undefined;
}

function blocked(refused: GateDecision["refused"] = "held"): GateDecision {
	return {
		reason:
			"This call did not run. It needs its own approval card. Do not retry or ask for approval by message.",
		refused,
	};
}

function stillOpen(): GateDecision {
	return {
		reason:
			"The approval card is still open. This call did not run. Do not retry it.",
		refused: "pending",
	};
}

/** A stored card reserves an operation. Only a fresh, personal press can release it. */
export async function recoverCard(
	{ call, signal }: { call: HeldCall; signal: AbortSignal | undefined },
	input: Record<string, unknown>,
	ask: Parameters<typeof openGateCard>[0] | undefined,
	turn: HoldTurn | undefined,
	context: RecoveryContext,
): Promise<GateDecision> {
	const { requests, speaker, tiers, describer } = context;
	if (!signal || !turn || !tiers || !speaker) return blocked();
	const signals = [signal];
	if (ask?.signal) signals.push(ask.signal);
	if (turn.signal) signals.push(turn.signal);
	const stop = AbortSignal.any(signals);
	const eligible = () =>
		(call.minTier === undefined || TIERS.includes(call.minTier)) &&
		TIERS.includes(tiers.minTier(call.tool)) &&
		requests.reservation(call) === call &&
		!requests.reservedForAnother(call, speaker);
	const current = () => {
		if (stop.aborted || !eligible() || canonicalJson(input) !== call.input)
			return false;
		const source = turn.toolTurn(stop);
		return (
			source.provenance !== "handoff" &&
			source.speaker?.principalId === speaker.principalId &&
			source.speaker?.tier === speaker.tier
		);
	};
	try {
		if (!current()) return blocked();
		if (requests.answerable(call)) return stillOpen();
		const lookup = describer.describe(
			call.tool,
			structuredClone(input),
			{ ...turn, signal: stop, exact: true },
			(result) => result,
			call.action,
		);
		const judged = isPromise(lookup) ? await lookup : lookup;
		if (!judged || judged === STOPPED || !current()) return blocked();
		const minTier = context.minTier();
		if (minTier !== undefined && !TIERS.includes(minTier)) return blocked();
		const policy = heldCall(call.tool, input, judged, minTier);
		if (judged.supersede?.aborted) {
			requests.withdrawals.watch(call, judged.supersede);
			return blocked("withdrawn");
		}
		const release = requests.spend(policy, speaker, speaker);
		if (release)
			return { approvedBy: release.by, approvedPrompt: release.prompt };
		if (
			!ask ||
			!requests.retry(call, policy, speaker) ||
			!requests.reopen(call)
		)
			return blocked();
		const watch = judged.supersede
			? requests.withdrawals.watch(call, judged.supersede)
			: undefined;
		let pending = false;
		try {
			if (!current()) return blocked();
			const answer = await openGateCard(
				{ ...ask, signal: stop },
				{ held: call, copy: judged.copy, onDeclined: judged.onDeclined },
				watch,
				context.parameters,
				context.sizeOf,
				tiers,
				requests,
				speaker,
				{
					acceptLate: (prompt, approved) =>
						pending && eligible() && (!approved || requests.claimProof(prompt)),
				},
			);
			if (!current() || !requests.answerable(call))
				return blocked(watch?.withdrawn ? "withdrawn" : "held");
			if (answer.answer === "pending") {
				pending = true;
				return stillOpen();
			}
			if (answer.answer === "declined" || answer.answer === "cancelled") {
				requests.closeCard(call, false);
				if (answer.answer === "declined") notifyDeclined(judged.onDeclined);
				return blocked(answer.answer === "declined" ? "declined" : "held");
			}
			const { approvedBy, approvedPrompt } = answer;
			if (
				answer.answer !== "approved" ||
				!acceptsCard(call, approvedBy, answer.requester) ||
				!requests.claimProof(approvedPrompt)
			)
				return blocked(answer.answer === "expired" ? "expired" : "held");
			requests.closeCard(call, false);
			return { approvedOnCard: true, approvedBy, approvedPrompt };
		} finally {
			// Keep the original reservation card-only even after a failed post or invalid press.
			if (!pending) requests.detachCard(call, watch);
		}
	} catch {
		return blocked();
	}
}
