import type {
	TaskDetailView,
	TaskHistoryView,
	TaskSessionReceipt,
	TaskTurnView,
} from "../../src/api-types.ts";
import { taskRequest, turnedAway } from "./api.ts";
import { store } from "./app-store.ts";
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
		if (!(await begun(owner, receipt, failure, wait)) && signedIn(owner))
			failed();
	});
}

const signedIn = (owner: string) => store.getState().principal?.id === owner;

/** A turn can outlast a proxy, or the phone's connection: its conversation tells whether it began. */
async function begun(
	owner: string,
	{ session }: TaskSessionReceipt,
	failure: unknown,
	wait: number,
): Promise<boolean> {
	if (turnedAway(failure)) return false;
	// A phone that wakes is not back on the network at once.
	for (let left = 3; left > 0 && signedIn(owner); left--) {
		try {
			const { messages } = await taskRequest<TaskHistoryView>(
				owner,
				`${chatPath(session)}/history?limit=25&latest=1`,
			);
			return messages.some(({ role }) => role === "handoff");
		} catch {
			if (left > 1) await new Promise((done) => setTimeout(done, wait));
		}
	}
	return false;
}
