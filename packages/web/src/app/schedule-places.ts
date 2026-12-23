import type { AgentDirectory, TaskLedgerView } from "pi-roundtable";
import type { ScheduleTaskView } from "../api-types.ts";
import { needsSource } from "./work-handoff.ts";

/** What the schedules pane calls the conversations its tasks' schedules run in, by conversation. The
 * book is one owner's, so another owner's task has no name here; a finished or reassigned one has. */
export async function schedulePlaces(
	book: Pick<TaskLedgerView, "history" | "get">,
	directory: Pick<AgentDirectory, "agents">,
	conversationIds: Iterable<string>,
): Promise<Map<string, ScheduleTaskView>> {
	const places = new Map<string, ScheduleTaskView>();
	for (const conversationId of new Set(conversationIds)) {
		const page = await book.history(conversationId, { limit: 1 });
		const task = page && (await book.get(page.session.taskId));
		// A draft that never started follows the access to its source, which this pane does not check.
		if (!page || !task || needsSource(task)) continue;
		const { agent } = page.session;
		places.set(conversationId, {
			taskId: task.id,
			conversationId,
			title: task.title,
			knight:
				directory.agents().find(({ name }) => name === agent)?.displayName ??
				agent,
		});
	}
	return places;
}
