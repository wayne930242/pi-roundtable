import type {
	Api,
	AssistantMessage,
	ImageContent,
	Model,
} from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentRunError } from "../domain/errors.ts";
import { untilAborted } from "../kernel/until-aborted.ts";
import type {
	CompletionImage,
	CompletionRequest,
	Completions,
	CompletionWithImages,
} from "../plugin-api/completions.ts";
import { imageTypeOf } from "../shared/generate-image-tool.ts";
import { lastAssistant, textOf } from "../shared/session-messages.ts";
import { hostModel } from "./worker-task.ts";

const MAX_IMAGES = 2;
const MAX_IMAGES_MIB = 2;
/** Base64 this long is taken out of an error unread; from the shorter length on, when it is a picture's. */
const LONG_QUOTE = 64;
const SHORT_QUOTE = 16;

/** The pictures as Pi sends them. What it refuses is told without a byte of them. */
function pictures(images: readonly CompletionImage[]): ImageContent[] {
	if (images.length > MAX_IMAGES)
		throw new RangeError(
			`a request takes at most ${MAX_IMAGES} pictures, not ${images.length}`,
		);
	const bytes = images.reduce((sum, { data }) => sum + data.byteLength, 0);
	if (bytes > MAX_IMAGES_MIB * 1024 * 1024)
		throw new RangeError(
			`the pictures of a request are together at most ${MAX_IMAGES_MIB} MiB`,
		);
	return images.map(({ mimeType, data }, index) => {
		const which = `picture ${index + 1} of the request`;
		if (mimeType !== "image/png" && mimeType !== "image/jpeg")
			throw new RangeError(`${which} is not given as a PNG or JPEG`);
		if (imageTypeOf(data)?.mimeType !== mimeType)
			throw new RangeError(`${which} is not the ${mimeType} it is given as`);
		return {
			type: "image",
			mimeType,
			data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString(
				"base64",
			),
		};
	});
}

/** A provider's error without what it quotes of the pictures, plain or in escaped JSON. */
function withoutPictures(text: string, sent: readonly ImageContent[]): string {
	if (!sent.length) return text;
	const quotes = (run: string) => {
		if (run.length >= LONG_QUOTE) return true;
		// Letters of the message may stand right before or after the quote.
		for (let at = 0; at + SHORT_QUOTE <= run.length; at++) {
			const part = run.slice(at, at + SHORT_QUOTE);
			if (sent.some(({ data }) => data.includes(part))) return true;
		}
		return false;
	};
	return text.replace(/[A-Za-z0-9+/\\]+/g, (run) =>
		quotes(run.replaceAll("\\", "")) ? "[picture]" : run,
	);
}

/** The `COMPLETIONS` service: a request goes to the model as it is, outside every Pi session. */
export function completions(
	modelRuntime: Pick<ModelRuntime, "getModel" | "completeSimple">,
): Completions {
	const takesImages = (model: Model<Api>) => model.input.includes("image");

	/** Whether the pictures that went with the request reached the model that answered it. */
	function reached(asked: Model<Api>, message: AssistantMessage): boolean {
		const { provider, model, responseModel } = message;
		// Pi leaves the pictures out for a model without them, as a routing model may have chosen.
		if (!takesImages(modelRuntime.getModel(provider, model) ?? asked))
			return false;
		// Its provider may have let another model answer. A name nobody lists is another one of the same.
		const other =
			responseModel && modelRuntime.getModel(provider, responseModel);
		return !other || takesImages(other);
	}

	function complete(
		request: CompletionRequest & { images: readonly CompletionImage[] },
	): Promise<CompletionWithImages>;
	function complete(
		request: CompletionRequest & { images?: undefined },
	): Promise<string>;
	async function complete({
		system,
		text,
		model,
		thinking = "off",
		signal,
		images,
	}: CompletionRequest & {
		images?: readonly CompletionImage[];
	}): Promise<CompletionWithImages | string> {
		signal.throwIfAborted();
		const given = pictures(images ?? []);
		const asked = hostModel(modelRuntime, model);
		const sent = takesImages(asked) ? given : [];
		let message: AssistantMessage;
		try {
			message = await untilAborted(
				modelRuntime.completeSimple(
					asked,
					{
						systemPrompt: system,
						messages: [
							{
								role: "user",
								content: sent.length ? [{ type: "text", text }, ...sent] : text,
								timestamp: Date.now(),
							},
						],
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
		} catch (error) {
			signal.throwIfAborted();
			if (!sent.length) throw error;
			// The error itself may hold the whole request.
			throw new AgentRunError(
				withoutPictures(
					error instanceof Error ? error.message : String(error),
					sent,
				),
			);
		}
		const last = lastAssistant([message]);
		if (!last.ok) throw new AgentRunError(withoutPictures(last.error, sent));
		const answer = textOf(last.message.content);
		if (!answer.trim()) throw new AgentRunError("the answer is empty");
		if (!images) return answer;
		return {
			text: answer,
			sawImages: sent.length > 0 && reached(asked, message),
		};
	}
	return { complete };
}
