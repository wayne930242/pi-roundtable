import {
	type CompletionImage,
	type Completions,
	ConfigError,
	type ThinkingLevel,
} from "pi-roundtable";
import { errorKind } from "../../pocket/error-kind.ts";
import { BUILDER } from "./limits.ts";
import { PlanError } from "./plan.ts";

const THINKING: ThinkingLevel = "medium";

export interface ModelHost {
	completions: Completions;
	model: string;
	signal: AbortSignal;
	/** Shared across all parts and repairs of this run. */
	calls: number;
	picture?(result: "seen" | "not seen" | "retry without picture"): void;
	/** A call ended without an answer: what kind of error it was. */
	failed(kind: ReturnType<typeof errorKind>): void;
}

function interrupted(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "AbortError" ||
			error.name === "TimeoutError" ||
			("code" in error &&
				(error.code === "ETIMEDOUT" || error.code === "ABORT_ERR")))
	);
}

/** A picture can help a repair, but the words on their own are enough. */
export async function askModel(
	asked: { system: string; text: string; image?: CompletionImage | undefined },
	host: ModelHost,
): Promise<string> {
	const { completions, model, signal, failed } = host;
	const { image, ...words } = asked;
	const request = {
		...words,
		model,
		thinking: THINKING,
		signal: AbortSignal.any([signal, AbortSignal.timeout(BUILDER.callMs)]),
	};
	for (let picture = image; ; picture = undefined) {
		signal.throwIfAborted();
		if (host.calls >= BUILDER.calls || request.signal.aborted)
			throw new PlanError("no_answer");
		host.calls++;
		try {
			if (!picture) return await completions.complete(request);
			const answer = await completions.complete({
				...request,
				images: [picture],
			});
			host.picture?.(
				typeof answer !== "string" && answer.sawImages ? "seen" : "not seen",
			);
			return typeof answer === "string" ? answer : answer.text;
		} catch (error) {
			signal.throwIfAborted();
			if (
				picture &&
				!(error instanceof ConfigError) &&
				!request.signal.aborted &&
				!interrupted(error) &&
				host.calls < BUILDER.calls
			) {
				host.picture?.("retry without picture");
				continue;
			}
			failed(errorKind(error));
			throw new PlanError(
				error instanceof ConfigError ? "no_model" : "no_answer",
			);
		}
	}
}
