import { translate as t } from "../lib/messages.ts";
import { toast } from "../lib/toast.ts";

/** Takes the last notice with a way back off the page. */
let last: AbortController | undefined;

/**
 * Tells what was done, with the way back where there is one. Of those with a way back only the newest
 * stands: two would lie over the form he goes on with, and what the one before told of can still be
 * changed where it is, a record in its sheet and a look in the list of versions.
 */
export function tell(
	text: string,
	undo: (() => void) | undefined,
	ended: AbortSignal,
	full?: string,
): void {
	if (!undo) {
		toast(text, "info", undefined, ended, full);
		return;
	}
	last?.abort();
	const own = new AbortController();
	last = own;
	if (ended.aborted) return;
	ended.addEventListener("abort", () => own.abort(), { signal: own.signal });
	toast(text, "info", { label: t("Undo"), run: undo }, own.signal, full);
}
