import type { TaskSummaryView } from "../../src/api-types.ts";
import { translate as t } from "./messages.ts";

/**
 * An earlier request, whose answer was lost, had made the task already, and what is sent now is not
 * what stands there. The task is left as it is, and what is sent next is another one.
 */
export class MadeBefore extends Error {
	constructor(readonly task: TaskSummaryView) {
		super(
			t(
				"“{title}” was already made when you sent this before, and was not changed now. Send again to make another task.",
				{ title: task.title.trim() || t("Untitled task") },
			),
		);
	}
}
