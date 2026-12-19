import type { HeldCall } from "../../domain/conversation.ts";
import type { OwnerIdentity } from "../../identity/owner-identity.ts";
import { tierAtLeast } from "../../identity/speakers.ts";
import { higherTier } from "../../plugin-api/holds.ts";
import type { ToolTiers } from "../tool-tiers.ts";
import type { FileSizeOf } from "./approval-card.ts";
import { gateCardDecision, openGateCard } from "./gate-card.ts";
import {
	type GateDecision,
	type Needing,
	type SpeakerRef,
	withdrawn,
} from "./gate-refusals.ts";
import {
	CONFIRMATION_TTL_MS,
	canonicalJson,
	mayApproveNamed,
	sameCall,
} from "./held-calls.ts";
import { mayRelease, speakerOnly } from "./original-speaker.ts";
import { Withdrawals } from "./withdrawals.ts";

interface HandoffTurn {
	speaker: SpeakerRef | undefined;
	isPrivate: boolean;
	addressee: OwnerIdentity;
	tiers: ToolTiers | undefined;
	sizeOf: FileSizeOf;
	parameters: unknown;
	signal: AbortSignal | undefined;
}

function blocked(refused: "held" | "expired" = "held"): GateDecision {
	return {
		reason:
			"This call did not run. It needs its own approval card in this turn. Do not retry it or ask for confirmation by message.",
		refused,
	};
}

/** A handoff with an existing batch has no message, retry or late-answer path of its own. */
export class HandoffCards {
	readonly #calls: Pick<HeldCall, "tool" | "input">[];
	readonly #prompts = new Set<string>();
	readonly #end = new AbortController();
	// Withdrawal wins the card race, but has no durable call or grant to forget.
	readonly #withdrawals = new Withdrawals(() => {});

	constructor(previous: readonly HeldCall[]) {
		this.#calls = previous.map(({ tool, input }) => ({ tool, input }));
	}

	get closed() {
		return this.#end.signal.aborted;
	}

	get watching() {
		return this.#withdrawals.size;
	}

	end() {
		this.#end.abort();
		this.#withdrawals.clear();
		this.#calls.length = 0;
		this.#prompts.clear();
	}

	/** Keep the starting keys even if the original request expires or is withdrawn mid-turn. */
	blocks(tool: string, input: Record<string, unknown>) {
		const key = { tool, input: canonicalJson(input) };
		return this.closed || this.#calls.some((call) => sameCall(call, key));
	}

	async decide(
		needing: Extract<Needing, { held: HeldCall }>,
		ask: Parameters<typeof openGateCard>[0] | undefined,
		turn: HandoffTurn,
	): Promise<GateDecision> {
		const { held: call, supersede } = needing;
		const { speaker, isPrivate, tiers } = turn;
		// Parallel lookups may have begun before the first card was opened.
		if (!ask || needing.reserved || this.#calls.some((c) => sameCall(c, call)))
			return blocked();
		this.#calls.push({ tool: call.tool, input: call.input });
		if (supersede?.aborted) return withdrawn(call);
		if (isPrivate && !mayApproveNamed(speaker, call)) return blocked();
		if (
			speakerOnly(call) &&
			!mayRelease(call, speaker?.principalId, speaker, tiers)
		)
			return blocked();

		const close = new AbortController();
		const signals = [this.#end.signal, close.signal];
		if (turn.signal) signals.push(turn.signal);
		if (ask.signal) signals.push(ask.signal);
		const signal = AbortSignal.any(signals);
		if (signal.aborted) return blocked();
		const watch = supersede
			? this.#withdrawals.watch(call, supersede)
			: undefined;
		const expires = Date.now() + CONFIRMATION_TTL_MS;
		const timer = setTimeout(() => close.abort(), CONFIRMATION_TTL_MS);
		const stopped = Promise.withResolvers<undefined>();
		signal.addEventListener("abort", () => stopped.resolve(undefined), {
			once: true,
		});
		try {
			const answer = await Promise.race([
				openGateCard(
					{ ...ask, signal },
					needing,
					watch,
					turn.parameters,
					turn.sizeOf,
					tiers,
					undefined,
					speaker,
				),
				stopped.promise,
			]);
			if (Date.now() >= expires) return blocked("expired");
			if (signal.aborted || !answer || answer.answer === "pending")
				return blocked();
			if (answer.answer === "approved") {
				const { approvedBy: by, approvedPrompt: id } = answer;
				if (!id?.trim() || this.#prompts.has(id) || by?.auto) return blocked();
				this.#prompts.add(id);
				// A private answer never escalates. In a shared room the surface checks
				// the live tier of named approvers and owners at the press.
				if (
					by &&
					by.principalId !== speaker?.principalId &&
					(isPrivate || (!call.approverIds && !by.owner))
				)
					return blocked();
				const min = higherTier(tiers?.minTier(call.tool), call.minTier);
				if (
					min &&
					speaker?.tier &&
					(isPrivate || by?.principalId === speaker.principalId) &&
					!tierAtLeast(speaker.tier, min)
				)
					return blocked();
			}
			return gateCardDecision(answer, needing, watch, {
				...turn,
				held: async (reason) => blocked(reason),
			});
		} catch {
			return blocked();
		} finally {
			clearTimeout(timer);
			watch?.end();
			close.abort();
		}
	}
}
