import type {
	TaskDetailView,
	TaskSessionReceipt,
	TaskTurnView,
} from "../../src/api-types.ts";
import { taskRequest } from "./api.ts";
import { translate as t } from "./messages.ts";
import { chatPath, prepared, taskPath } from "./task-board-model.ts";
import { toast } from "./toast.ts";

/**
 * Starts the knight of a task made just now, as the board's own Start does: a conversation is linked,
 * and its first turn begins. Resolves once the turn was asked for; the turn itself takes as long as it takes.
 */
export async function startTask(owner: string, id: string): Promise<void> {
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
	}).catch(() =>
		toast(
			t("The knight could not start. Open the task to try again."),
			"danger",
		),
	);
}
