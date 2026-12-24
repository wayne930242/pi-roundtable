import { type ConsolePresentation, message } from "../features.ts";
import type { NumberWords } from "./answers.ts";

/** How the host tells numbers, in the language it is set to. */
export const wordsOf = (
	presentation: ConsolePresentation | undefined,
): NumberWords => {
	const hours = message(presentation, "{count} h");
	const minutes = message(presentation, "{count} min");
	const put = (words: string, count: number) =>
		words.replace("{count}", `${count}`);
	return {
		time: (h, min) =>
			[h && put(hours, h), (min || !h) && put(minutes, min)]
				.filter(Boolean)
				.join(" "),
	};
};
