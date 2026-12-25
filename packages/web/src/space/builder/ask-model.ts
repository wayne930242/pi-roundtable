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
	/** A call ended without an answer: what kind of error it was. */
	failed(kind: ReturnType<typeof errorKind>): void;
}

/** One call of the Builder's model, which has no tools and remembers nothing. */
export async function askModel(
	asked: { system: string; text: string; image?: CompletionImage | undefined },
	{ completions, model, signal, failed }: ModelHost,
): Promise<string> {
	const { image, ...words } = asked;
	const request = {
		...words,
		model,
		thinking: THINKING,
		signal: AbortSignal.any([signal, AbortSignal.timeout(BUILDER.callMs)]),
	};
	try {
		if (!image) return await completions.complete(request);
		const answer = await completions.complete({ ...request, images: [image] });
		return typeof answer === "string" ? answer : answer.text;
	} catch (error) {
		signal.throwIfAborted();
		failed(errorKind(error));
		throw new PlanError(
			error instanceof ConfigError ? "no_model" : "no_answer",
		);
	}
}
