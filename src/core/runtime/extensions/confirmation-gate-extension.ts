import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type {
	ApprovedBy,
	Prompts,
	PromptWait,
} from "../../interactions/prompts.ts";
import type { ToolTurn } from "../../plugin-api/define.ts";
import type { PersonalReservations } from "../managed-reservations.ts";
import type { PromptSlot } from "../prompt-slot.ts";
import type { ConfirmationGate, HoldTurn } from "./confirmation-gate.ts";
import { type ExactSource, exactHeld } from "./exact-held.ts";
import { namedApprover } from "./held-calls.ts";

// A veto is neither a stopped turn nor an unavailable card (which would
// put the operation up for approval by message).
class ReservationDenied extends Error {}

/** After the interim flush, bind the exact call shown on the card. Even an
 * ordinary card may become subject to a reservation before its answer. */
function guardedConfirm(
	slot: PromptSlot,
	cards: Prompts,
	claims: PersonalReservations,
): Prompts["confirm"] {
	return (title, message, signal, tier, wait, details, options) =>
		slot.waitForApproval(async () => {
			const check =
				details && (await claims.forCard(details.tool, details.input));
			if (signal?.aborted || cards !== slot.cards) return "cancelled" as const;
			if (!check) throw new ReservationDenied();
			const approverIds = options?.approvers && [...options.approvers];
			let pending = false;
			// A late Yes is released inside its claim, before its card can close.
			let settled = false;
			let approver: ApprovedBy | undefined;
			let prompt: string | undefined;
			const waiting = () =>
				!settled && !pending && !signal?.aborted && cards === slot.cards;
			const guardDecision = async (
				by: ApprovedBy | undefined,
				commit: () => void,
			) => {
				if (!namedApprover({ approverIds }, by)) return;
				const late = pending;
				await check.claim(by?.principalId, () => {
					if (!options?.supersede?.aborted && (late ? pending : waiting()))
						commit();
				});
			};
			const guarded: PromptWait | undefined = wait && {
				...wait,
				late(reply) {
					if (!pending || reply.kind !== "approval" || reply.approved !== false)
						return;
					pending = false;
					return wait.late({ ...reply, approved: false });
				},
				async approveLate(reply, current) {
					if (!pending || reply.kind !== "approval" || reply.approved !== true)
						return;
					const by = reply.approvedBy && { ...reply.approvedBy };
					const answer = { ...reply, approved: true, approvedBy: by };
					if (
						!namedApprover({ approverIds }, by) ||
						!(await check.admits(by?.principalId)) ||
						(current && current() !== true) ||
						!pending ||
						options?.supersede?.aborted
					)
						return;
					let text: string | undefined;
					await guardDecision(by, () => {
						if (!pending || (current && current() !== true)) return;
						pending = false;
						settled = true;
						text = wait.late(answer);
					});
					return text;
				},
			};
			const answer = await cards.confirm(
				title,
				message,
				signal,
				tier,
				guarded,
				details,
				{
					...options,
					...(check.personal ? { speakerOnly: true } : {}),
					// Admission for a receipt is not a grant. Recheck the reported answer
					// below, including for older surfaces that do not ask before closing.
					async admitNow(by) {
						return (
							namedApprover({ approverIds }, by) &&
							(await check.admits(by?.principalId)) &&
							waiting() &&
							!options?.supersede?.aborted
						);
					},
					guardDecision,
					approvedBy(by) {
						approver = { ...by };
					},
					approvedPrompt(id) {
						prompt = id;
					},
				},
			);
			pending = answer === "pending";
			if (answer === "approved") {
				const by = approver,
					id = prompt;
				if (!(await check.admits(by?.principalId)))
					throw new ReservationDenied();
				if (by) options?.approvedBy?.(by);
				if (id !== undefined) options?.approvedPrompt?.(id);
			}
			return answer;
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
			const granted = gate.grantFor(event.toolCallId);
			gate.finish(event.toolCallId);
			if (!approved.delete(event.toolCallId) || !granted) return undefined;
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
					prompts.confirm = guardedConfirm(slot, slot.cards, claims);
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
				if (error instanceof ReservationDenied) return unavailable;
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
