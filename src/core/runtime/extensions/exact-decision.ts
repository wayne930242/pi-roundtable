import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { Speaker } from "../../identity/speakers.ts";
import { notifyDeclined } from "./gate-refusals.ts";

export type ExactResult =
	| { status: "spent" | "stale" | "stopped" | "unknown" }
	| { status: "succeeded" | "failed"; result: AgentToolResult<unknown> };

/** The source queues this handle, not an instruction, tool name, or grant. */
interface Dispatch {
	readonly callId: string;
	/** Run in the original session's queue with the caller's live budget/Stop signal. */
	run(signal: AbortSignal): Promise<ExactResult>;
}

/** Process-local source control. Never expose to a client. Stop needs independent admission. */
export interface ExactHold {
	readonly id: string;
	readonly expiresAt: number;
	approve(actor: Speaker): Dispatch | undefined;
	decline(actor: Speaker): boolean;
	stop(): void;
}

interface Occurrence {
	invocationId?: string;
	expiresAt: number;
	supersede?: AbortSignal;
	onDeclined?: () => void | Promise<void>;
	admits(actor: Speaker): boolean;
	invoke(
		actor: Speaker,
		callId: string,
		signal: AbortSignal,
	): Promise<ExactResult>;
}

/** One synchronous decision, then at most one dequeue. A failed or uncertain run is never retried. */
export function exactDecision(occurrence: Occurrence): ExactHold {
	const stop = new AbortController();
	let phase: "open" | "queued" | "running" | "closed" = "open";
	const claim = (actor: Speaker) => {
		try {
			if (phase !== "open" || !occurrence.admits(actor)) return false;
		} catch {
			return false;
		}
		return (
			phase === "open" &&
			!stop.signal.aborted &&
			!occurrence.supersede?.aborted &&
			Date.now() < occurrence.expiresAt
		);
	};
	return Object.freeze({
		id: crypto.randomUUID(),
		expiresAt: occurrence.expiresAt,
		approve(person: Speaker): Dispatch | undefined {
			const actor = Object.freeze({ ...person });
			if (!claim(actor)) return;
			phase = "queued";
			const callId = occurrence.invocationId ?? crypto.randomUUID();
			return Object.freeze({
				callId,
				async run(budget: AbortSignal): Promise<ExactResult> {
					if (phase !== "queued") return { status: "spent" };
					phase = "running";
					try {
						const signal = AbortSignal.any([stop.signal, budget]);
						if (signal.aborted) return { status: "stopped" };
						const outcome = await occurrence.invoke(actor, callId, signal);
						return signal.aborted ? { status: "stopped" } : outcome;
					} catch {
						// Losing the result after dispatch must not turn into a retry.
						return {
							status:
								stop.signal.aborted || budget.aborted ? "stopped" : "unknown",
						};
					} finally {
						phase = "closed";
					}
				},
			});
		},
		decline(actor: Speaker) {
			if (!claim(actor)) return false;
			phase = "closed";
			notifyDeclined(occurrence.onDeclined);
			return true;
		},
		stop() {
			if (phase === "closed") return;
			if (phase === "open") phase = "closed";
			stop.abort();
		},
	});
}
