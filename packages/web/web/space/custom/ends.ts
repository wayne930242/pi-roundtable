import type { EndReason } from "../../../src/space/frame/host.ts";
import { translate as t } from "../../lib/messages.ts";

/** What became of a part, for the one who looks at the page. */
export function endText(reason: EndReason, opened: boolean): string {
	if (!opened) return t("This part did not open.");
	switch (reason) {
		case "focus":
			return t(
				"This part took the cursor while you typed elsewhere and was closed.",
			);
		case "stuck":
		case "heavy":
			return t("This part was too slow and was closed.");
		case "data":
			return t("There is too much in this part to show it.");
		case "silent":
		case "moved":
		case "message":
		case "flood":
			return t("This part did something it may not do and was closed.");
	}
}

/**
 * Prefill only: the owner sees the whole sentence and sends it himself. A
 * knight may have chosen the title. Keep it on one line inside the localized
 * quotes; never include the part's own explanation of its mistake.
 */
export function helpText(
	name: string,
	{ line, opened = true }: { line?: number | undefined; opened?: boolean },
): string {
	const title = JSON.stringify(name)
		.slice(1, -1)
		.replace(
			/[“”「」\u2028\u2029]/gu,
			(c) => `\\u${c.charCodeAt(0).toString(16)}`,
		);
	if (line !== undefined)
		return t(
			"Something in “{title}” goes wrong at line {line} of its code. Please look into it.",
			{ title, line },
		);
	return opened
		? t("“{title}” went wrong. Please look into it.", { title })
		: t("“{title}” does not open. Please look into it.", { title });
}
