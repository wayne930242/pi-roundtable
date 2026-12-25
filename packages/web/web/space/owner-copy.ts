import { translate as t } from "../lib/messages.ts";

/** Only the console offers a conversation about a part, or can reschedule a task. */
export const ownerCopy = {
	ask: () => t("Ask the Helper to look"),
	passed: () => t("That time has passed. Ask a knight to set a new one."),
};
