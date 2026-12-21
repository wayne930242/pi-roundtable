import { SYSTEM_PRINCIPAL, type ToolTurn } from "pi-roundtable";
import type { CodingJob, CodingStart } from "./coding-desk.ts";

export const TASK_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A running or queued coding task, as `CodingDesk.tasks` lists it. */
export interface CodingTask {
	job: CodingStart;
	status: "running" | "queued";
	/** Its place in the queue, from 1, for a queued task. */
	queuePosition?: number;
}
/** What `CodingDesk.cancel` did. */
export type CancelResult =
	/** The task was queued and is dropped; it never ran. */
	| { status: "dropped"; job: CodingJob }
	/**
	 * Cancellation prevents integration even if the worker already finished. Its commits stay
	 * on `branch` in the worktree `dir`; `commits` is provisional while `settled` is false.
	 */
	| {
			status: "stopped";
			job: CodingJob;
			branch?: string;
			dir?: string;
			commits: string[];
			settled: boolean;
	  }
	/** No cancellable task has that UUID. */
	| { status: "refused"; reason: string };

export const unknownTask =
	"No cancellable coding task with this taskId. Check repo_task_list.";

/** What a cancelled run's report says in place of the worker's own. */
export function cancelledText(by: string): string {
	return `cancelled by ${by}; the worker was stopped and its commits were not merged into the clone`;
}
export function droppedText(by: string): string {
	return `cancelled by ${by} before it ran; nothing ran, so start it again if it is still wanted`;
}

/** Whether the turn may see and cancel the job: an owner speaking sees all, an agent its own. */
export function mayControl(job: CodingJob, turn: ToolTurn): boolean {
	const { speaker } = turn;
	if (speaker?.tier === "owner" && speaker.principalId !== SYSTEM_PRINCIPAL)
		return true;
	if (turn.agent) return job.agent === turn.agent.name;
	// Outside an agent's turn, the person who started it, never the host's own turns.
	return (
		job.agent === undefined &&
		speaker !== undefined &&
		speaker.principalId !== SYSTEM_PRINCIPAL &&
		job.starter?.speaker.principalId === speaker.principalId
	);
}

/** Who a turn is, for "cancelled by …". */
export function callerName(turn: ToolTurn): string {
	return (
		turn.speaker?.name ??
		turn.agent?.name ??
		turn.speaker?.principalId ??
		"the host"
	);
}

/** One line for a task in a list. */
export function taskLine(task: CodingTask): string {
	const { job } = task;
	const who = job.agent ?? job.starter?.speaker.name ?? "the owner";
	const when =
		task.status === "running"
			? `running since ${job.startedAt.toISOString()}`
			: `queued (position ${task.queuePosition}) since ${(job.queuedAt ?? job.startedAt).toISOString()}`;
	const first = job.task.split("\n", 1)[0]?.slice(0, 200) ?? "";
	return `#${job.id} ${job.repo}, ${when}, taskId: ${job.taskId}, started by ${who}: ${first}`;
}

/** The promise's value, or undefined when it takes longer than `ms`. */
export async function within<T>(
	promise: Promise<T>,
	ms: number,
): Promise<T | undefined> {
	let timer: Timer | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<undefined>((resolve) => {
				timer = setTimeout(resolve, ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** What a report says in place of the worker's own when the host's shutdown stopped it. */
export const interruptedText =
	"the host shut down while the worker ran, so the worker was stopped; its commits were not merged into the clone";
export const stoppedOutsideText =
	"the worker was stopped by a signal from outside the desk; its commits were not merged into the clone";
export const stoppedOutsideReason =
	"the worker was stopped from outside the desk (a signal to its process); its tracked changes were saved in a wip: commit, untracked files were not, and the work stays on its branch and worktree";
export const interruptedReason =
	"the host shut down while the task ran; its tracked changes were saved in a wip: commit, untracked files were not, and the work stays on its branch and worktree";
/**
 * The abort reason of a host shutdown. A worker stopped with it is asked to wind down and save a
 * wip commit; one stopped for any other reason (a cancel, its time) is killed and leaves nothing.
 */
export const hostStopping = "the host is stopping";
/** Said when a task could not start because the host is draining before a restart. */
export const notStartedText =
	"not started: host restarting, dispatch again after restart";
/** Why an aborted worker's branch is not merged. */
export function notMergedReason(run: {
	cancelledBy?: string | undefined;
	interrupted?: boolean | undefined;
	timedOut?: number | undefined;
	stoppedOutside?: boolean | undefined;
	workerFinished: boolean;
}): string {
	if (run.cancelledBy !== undefined)
		return `the task was cancelled by ${run.cancelledBy}${run.workerFinished ? " after the worker finished but before integration" : ""}`;
	if (run.timedOut === undefined && run.interrupted)
		return run.workerFinished
			? "the host shut down after the worker finished but before integration"
			: interruptedReason;
	if (run.stoppedOutside) return stoppedOutsideReason;
	return `the worker was stopped${run.timedOut === undefined ? "" : ` after ${Math.round(run.timedOut / 60_000)} minutes without finishing`}; its work stays on its branch and worktree`;
}
