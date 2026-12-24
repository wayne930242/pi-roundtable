import type { ThinkingLevel } from "../domain/models.ts";

/** A picture a model reads beside the text: the bytes of a whole PNG or JPEG file. */
export interface CompletionImage {
	mimeType: "image/png" | "image/jpeg";
	data: Uint8Array;
}

/** The answer to a request with pictures. */
export interface CompletionWithImages {
	/** The model's text. */
	text: string;
	/**
	 * Whether the model that answered was given the pictures; false when it takes none and answered
	 * from the text alone. It speaks for the model that answered: the one a routing model chose, or
	 * the one its provider fell back to, not the one that was asked.
	 */
	sawImages: boolean;
}

export interface CompletionRequest {
	/** The whole system prompt. */
	system: string;
	/** The one user message. */
	text: string;
	/** `<provider>/<id>`, such as an agent's from `AgentTeam.modelOf`. */
	model: string;
	/** Default "off". */
	thinking?: ThinkingLevel;
	/** Aborting it ends the call; `complete` then rejects with the signal's reason, whatever the provider does. */
	signal: AbortSignal;
}

/**
 * Asks a model of the host once, outside every conversation: no tools, no history, no memory, and
 * nothing added to the request. The call is stored nowhere and shows in no room.
 */
export interface Completions {
	/**
	 * The same with pictures: at most 2, together at most 2 MiB. Others, and one whose bytes are not
	 * of its type, are refused with a `RangeError` before any model is called. No error carries their
	 * bytes. A provider of your own that knows no pictures answers with a plain string, as to a
	 * request without them: its model read the text alone.
	 */
	complete(
		request: CompletionRequest & { images: readonly CompletionImage[] },
	): Promise<CompletionWithImages | string>;
	/**
	 * The model's text. Rejects with an `AgentRunError` for a failed or empty answer, and with a `ConfigError`
	 * when the host has no such model. Pi's runtime loads the models of the plugins' `piPackages` in its
	 * preflight, before the host's services start; a host with another `runtime` provider does not have them.
	 */
	complete(
		request: CompletionRequest & { images?: undefined },
	): Promise<string>;
}
