import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentRunError } from "../domain/errors.ts";
import { untilAborted } from "../kernel/until-aborted.ts";
import type { Completions } from "../plugin-api/services.ts";
import { lastAssistant, textOf } from "../shared/session-messages.ts";
import { hostModel } from "./worker-task.ts";

/** The `COMPLETIONS` service: a request goes to the model as it is, outside every Pi session. */
export function completions(
	modelRuntime: Pick<ModelRuntime, "getModel" | "completeSimple">,
): Completions {
	return {
		async complete({ system, text, model, thinking = "off", signal }) {
			signal.throwIfAborted();
			const message = await untilAborted(
				modelRuntime.completeSimple(
					hostModel(modelRuntime, model),
					{
						systemPrompt: system,
						messages: [{ role: "user", content: text, timestamp: Date.now() }],
					},
					// A one-off prompt: nothing is kept for a next request.
					{
						signal,
						cacheRetention: "none",
						...(thinking !== "off" && { reasoning: thinking }),
					},
				),
				signal,
			);
			const last = lastAssistant([message]);
			if (!last.ok) throw new AgentRunError(last.error);
			const answer = textOf(last.message.content);
			if (!answer.trim()) throw new AgentRunError("the answer is empty");
			return answer;
		},
	};
}
