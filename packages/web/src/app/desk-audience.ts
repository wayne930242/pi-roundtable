import {
	type PromptScope,
	SYSTEM_PRINCIPAL,
	TIERS,
	type Tier,
} from "pi-roundtable";

import type { Answerer } from "./desk-types.ts";

export const atLeast = (tier: Tier, least: Tier) =>
	TIERS.indexOf(tier) >= TIERS.indexOf(least);

/**
 * Who may approve a call held at `minTier`, as a test of the person who answers; undefined when
 * no one may, so the call is unavailable at once.
 */
export function approvalAudience(
	scope: PromptScope | undefined,
	minTier: Tier,
	approvers: readonly string[] | undefined,
	speakerOnly: boolean,
): ((from: Answerer) => boolean) | undefined {
	if (!scope) return speakerOnly ? undefined : (from) => from.tier === "owner";
	const speaker = scope.principalId;
	if (speakerOnly && speaker === SYSTEM_PRINCIPAL) return undefined;

	const onlySpeaker = speakerOnly || scope.escalate === "none";
	// Only an omitted list defaults to the speaker. An empty one leaves owners alone.
	const named = new Set(approvers ?? [speaker]);
	const admits = (from: Pick<Answerer, "principalId" | "tier">) =>
		(!onlySpeaker || from.principalId === speaker) &&
		atLeast(from.tier, minTier) &&
		(from.tier === "owner" || named.has(from.principalId));

	// If nobody can stand in for the speaker, check at posting as well as at each press.
	return onlySpeaker && !admits(scope) ? undefined : admits;
}

/** Who may answer a question: the speaker, and the owners where the scope escalates; without a scope, the owners. */
export function questionAudience(scope: PromptScope | undefined) {
	if (!scope) return (from: Answerer) => from.tier === "owner";
	const person = scope.principalId;
	if (scope.escalate === "none")
		return (from: Answerer) => from.principalId === person;
	return (from: Answerer) =>
		from.principalId === person || from.tier === "owner";
}
