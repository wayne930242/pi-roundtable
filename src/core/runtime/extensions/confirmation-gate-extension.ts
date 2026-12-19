import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { Prompts } from "../../interactions/prompts.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type { PersonalReservations } from "../managed-reservations.ts";
import type { PromptSlot } from "../prompt-slot.ts";
import type { ConfirmationGate, HoldTurn } from "./confirmation-gate.ts";
import { type ExactSource, exactHeld } from "./exact-held.ts";

/** Check after the interim flush. A late answer can start a turn with the
 * tool input, so its speaker must match before the surface gets that text. */
function guardedConfirm(
	slot: PromptSlot,
	cards: Prompts,
	access: () => ReturnType<PersonalReservations["access"]>,
): Prompts["confirm"] {
	return (title, message, signal, tier, wait, details, options) =>
		slot.waitForApproval(async () => {
			const actor = await access();
			if (!actor || cards !== slot.cards) return "cancelled" as const;
			if (actor === "free")
				return cards.confirm(
					title,
					message,
					signal,
					tier,
					wait,
					details,
					options,
				);
			const { principalId } = actor;
			let matched = false;
			const answer = await cards.confirm(
				title,
				message,
				signal,
				tier,
				wait && {
					...wait,
					late(reply) {
						if (
							reply.kind === "approval" &&
							reply.approved &&
							reply.approvedBy?.principalId !== principalId
						)
							return;
						return wait.late(reply);
					},
				},
				details,
				{
					...options,
					speakerOnly: true,
					approvedBy(by) {
						matched = by.principalId === principalId;
						if (matched) options?.approvedBy?.(by);
					},
				},
			);
			return answer === "approved" && !matched
				? ("cancelled" as const)
				: answer;
		});
}

/**
 * Without a slot, or with an empty one, every call that needs confirmation is held. `turnOf` builds
 * the turn a hold that looks things up receives; without it, such a hold is not asked in a turn.
 */
export function confirmationGateExtension(
	gate: ConfirmationGate,
	slot?: PromptSlot,
	turnOf?: (signal: AbortSignal) => ToolTurn,
	exact?: ExactSource | ((tool: string) => ExactSource | undefined),
	reservations?: PersonalReservations,
): ExtensionFactory {
	return (pi) => {
		/** Calls a card's approval released, until their results are back. */
		const approved = new Set<string>();
		pi.on("tool_result", (event) => {
			gate.finish(event.toolCallId);
			if (!approved.delete(event.toolCallId)) return undefined;
			const outcome = event.isError
				? "It was approved on its card and ran, but it failed:"
				: "It was approved on its card and ran; its result follows.";
			return {
				content: [{ type: "text", text: outcome }, ...event.content],
			};
		});
		pi.on("tool_call", async (event, ctx) => {
			// A tool call id the model reused must not inherit an earlier call's approval.
			gate.finish(event.toolCallId);
			approved.delete(event.toolCallId);
			const claims = reservations?.handles(event.toolName)
				? reservations
				: undefined;
			const available = claims
				? () => claims.permits(event.toolName, event.input)
				: undefined;
			const prompts = slot?.prompts;
			let ask: Parameters<ConfirmationGate["review"]>[2];
			if (prompts && slot) {
				if (claims && slot.cards)
					prompts.confirm = guardedConfirm(slot, slot.cards, () =>
						claims.access(event.toolName, event.input),
					);
				ask = { prompts, asker: slot.asker };
				if (ctx.signal) ask.signal = ctx.signal;
			}
			const unavailable = {
				block: true,
				reason: "The held operation is unavailable. It did not run.",
			};
			const managed =
				typeof exact === "function" ? exact(event.toolName) : exact;
			if (!managed?.invocationId && available && !(await available()))
				return unavailable;
			const turn: HoldTurn | undefined = turnOf
				? {
						toolTurn: turnOf,
						available,
						...(ctx.signal ? { signal: ctx.signal } : {}),
					}
				: undefined;
			let decision: Awaited<ReturnType<ConfirmationGate["decide"]>>;
			if (managed && event.toolName === managed.tool) {
				try {
					return await exactHeld(gate, managed, event, ctx.signal);
				} catch {
					// Never include a server proof, database error or adapter diagnostic in model input.
					return unavailable;
				}
			}
			try {
				decision = await gate.decide(
					event.toolName,
					event.input as Record<string, unknown>,
					ask,
					turn,
					// A host that gives no tool list shows the call as JSON.
					pi.getAllTools?.().find((tool) => tool.name === event.toolName)
						?.parameters,
				);
			} catch (error) {
				// A hold rule that fails must not let the call run unjudged.
				if (ctx.signal?.aborted) throw error;
				return {
					block: true,
					reason: `The call was blocked because its safety check failed (${error instanceof Error ? error.message : String(error)}). It was not run.`,
				};
			}
			const { reason, approvedOnCard, approvedBy, approvedPrompt, refused } =
				decision;
			const grant =
				approvedBy ||
				approvedPrompt ||
				approvedOnCard ||
				decision.anonymousRelease
					? {
							...(approvedBy ? { by: approvedBy } : {}),
							...(approvedPrompt ? { prompt: approvedPrompt } : {}),
						}
					: undefined;
			if (
				!reason &&
				claims &&
				!(await claims.permits(event.toolName, event.input, grant))
			)
				return unavailable;
			if (approvedOnCard) approved.add(event.toolCallId);
			if (!reason && grant) gate.grant(event.toolCallId, grant);
			if (refused) slot?.refuse(event.toolCallId, refused);
			return reason ? { block: true, reason } : undefined;
		});
	};
}
