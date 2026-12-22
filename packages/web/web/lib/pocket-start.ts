import type {
	TaskDetailView,
	TaskHistoryView,
	TaskSessionReceipt,
	TaskTurnView,
} from "../../src/api-types.ts";
import { taskRequest, turnedAway } from "./api.ts";
import { translate as t } from "./messages.ts";
import { chatPath, prepared, taskPath } from "./task-board-model.ts";

/**
 * Starts the knight of a task made just now, as the board's own Start does: a conversation is linked,
 * and its first turn begins. Resolves once the turn was asked for; the turn itself takes as long as it takes.
 * `failed` hears later that it did not begin.
 */
export async function startTask(
	owner: string,
	id: string,
	failed: () => void,
	wait = 3000,
): Promise<void> {
	const post = <T>(path: string, body: object) =>
		taskRequest<T>(owner, path, {
			method: "POST",
			body: JSON.stringify(body),
		});
	const task = await taskRequest<TaskDetailView>(owner, taskPath(id));
	const receipt = await post<TaskSessionReceipt>(`${taskPath(id)}/sessions`, {
		version: task.version,
		assignmentVersion: task.assignmentVersion,
	});
	const next = prepared(task, receipt);
	if (!next)
		throw new Error(t("This task changed. Check it before trying again."));
	post<TaskTurnView>(`${chatPath(receipt.session)}/start`, {
		version: next.version,
		assignmentVersion: next.assignmentVersion,
		requestId: crypto.randomUUID(),
	}).catch(async (failure) => {
		// A turn can outlast a proxy, or the phone's connection: its conversation tells whether it began.
		const read = turnedAway(failure)
			? undefined
			: await taskRequest<TaskHistoryView>(
					owner,
					`${chatPath(receipt.session)}/history?limit=25&latest=1`,
				).catch(() => undefined);
		if (!read?.messages.some(({ role }) => role === "handoff")) failed();
	});
}
