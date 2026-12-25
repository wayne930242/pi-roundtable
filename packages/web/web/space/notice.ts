import { translate as t } from "../lib/messages.ts";
import { toast } from "../lib/toast.ts";

/** Replaces the last confirmation, never a question about an unanswered request. */
let last: AbortController | undefined;

/** Only the newest confirmation stands: two would cover the form he goes on with. */
export function tell(
	text: string,
	undo: (() => void) | undefined,
	ended: AbortSignal,
	full?: string,
): void {
	if (ended.aborted) return;
	last?.abort();
	const own = new AbortController();
	last = own;
	ended.addEventListener("abort", () => own.abort(), { signal: own.signal });
	toast(
		text,
		"info",
		undo && { label: t("Undo"), run: undo },
		own.signal,
		full,
	);
}
