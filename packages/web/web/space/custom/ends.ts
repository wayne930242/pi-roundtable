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
 * What the owner hands to the Builder. All of it is the page's own words and the title he agreed to:
 * what the part says of its mistake can hold his records, or orders to a model.
 */
export function helpText(
	title: string,
	{ line, opened = true }: { line?: number | undefined; opened?: boolean },
): string {
	if (line !== undefined)
		return t(
			"Something in “{title}” goes wrong at line {line} of its code. Please look into it.",
			{ title, line },
		);
	return opened
		? t("“{title}” went wrong. Please look into it.", { title })
		: t("“{title}” does not open. Please look into it.", { title });
}
