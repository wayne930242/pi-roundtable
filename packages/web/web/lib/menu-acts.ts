// What the task column's menus do at the host. Each says how far it got and reads the lists again, so
// a part that failed leaves a true picture, and nothing is tried a second time by itself.

import type {
	StandingScheduleInput,
	StandingView,
	TaskDetailView,
	TaskSummaryView,
	TaskUpdateInput,
	WorkSchedule,
} from "../../src/api-types.ts";
import { ApiFailure, api, messageOf } from "./api.ts";
import { translate as t } from "./messages.ts";
import { taskPath } from "./task-board-model.ts";
import type { TaskGrant } from "./task-grant.ts";
import { toast } from "./toast.ts";
import { segmentPath } from "./work-segment.ts";

export interface MenuHost {
	grant: TaskGrant;
	/** Takes a saved task into the list before the next read. */
	save(task: TaskSummaryView): void;
	/** Reads the lists again. */
	refresh(): void;
}

export interface Segment {
	kind: "room" | "archive";
	room: string;
	generation: string;
	segment: number;
}

const stale = () => t("This task changed. Check it before trying again.");
const conflicts = (failure: unknown) =>
	failure instanceof ApiFailure && failure.status === 409;
/** Why a task's write was not taken: a version that moved says so in the page's own words. */
export const reason = (failure: unknown) =>
	conflicts(failure) ? stale() : messageOf(failure);

export async function changeTask(
	host: MenuHost,
	task: TaskSummaryView,
	change: TaskUpdateInput["change"],
): Promise<boolean> {
	try {
		host.save(
			await host.grant.access<TaskDetailView>(taskPath(task.id), undefined, {
				version: task.version,
				change,
			} satisfies TaskUpdateInput),
		);
		return true;
	} catch (failure) {
		toast(reason(failure), "danger");
		return false;
	} finally {
		host.refresh();
	}
}

/** Runs `one` on each, and stops at the first refusal; says how many went through. */
async function each<T>(
	items: readonly T[],
	one: (item: T) => Promise<unknown>,
) {
	let done = 0;
	try {
		for (const item of items) {
			await one(item);
			done += 1;
		}
		return { done };
	} catch (failure) {
		return { done, failure };
	}
}

/** Pauses every schedule that runs, or resumes every one that is paused. */
export async function pauseSchedules(
	host: MenuHost,
	schedules: readonly WorkSchedule[],
	paused: boolean,
) {
	const due = schedules.filter((one) => !!one.paused !== paused);
	const result = await each(due, (one) =>
		api.setSchedulePaused(one.id, paused),
	);
	if ("failure" in result) {
		const words = {
			done: result.done,
			total: due.length,
			reason: messageOf(result.failure),
		};
		toast(
			paused
				? t("Paused {done} of {total} schedules: {reason}", words)
				: t("Resumed {done} of {total} schedules: {reason}", words),
			"danger",
		);
	} else toast(paused ? t("Schedules paused.") : t("Schedules resumed."));
	host.refresh();
}

/** Cancels every schedule of a room; its conversation stays. */
export async function endRoomStanding(
	host: MenuHost,
	schedules: readonly WorkSchedule[],
) {
	const result = await each(schedules, (one) => api.cancelSchedule(one.id));
	if ("failure" in result)
		toast(
			t(
				"Cancelled {done} of {total} schedules. The rest are still set: {reason}",
				{
					done: result.done,
					total: schedules.length,
					reason: messageOf(result.failure),
				},
			),
			"danger",
		);
	else toast(t("Standing work ended."));
	host.refresh();
}

export const readStanding = (host: MenuHost, taskId: string) =>
	host.grant.access<StandingView>(`${taskPath(taskId)}/standing`);

export const changeTiming = (
	host: MenuHost,
	task: TaskSummaryView,
	view: StandingView,
	slot: number,
	action: "pause" | "remove",
) =>
	host.grant.access(
		`${taskPath(task.id)}/standing/schedules/${slot}/${action}`,
		undefined,
		{
			id: view.settings.id,
			taskVersion: task.version,
		} satisfies StandingScheduleInput,
	);

/** Pauses every timing of a standing task that still has a run ahead. */
export async function pauseStanding(host: MenuHost, task: TaskSummaryView) {
	let view: StandingView;
	try {
		view = await readStanding(host, task.id);
	} catch (failure) {
		toast(reason(failure), "danger");
		host.refresh();
		return;
	}
	const due = view.schedules.filter((one) => !one.paused && one.nextRun);
	const result = await each(due, (one) =>
		changeTiming(host, task, view, one.slot, "pause"),
	);
	if ("failure" in result)
		toast(
			t("Paused {done} of {total} schedules: {reason}", {
				done: result.done,
				total: due.length,
				reason: reason(result.failure),
			}),
			"danger",
		);
	else
		toast(due.length ? t("Schedules paused.") : t("No schedule is running."));
	host.refresh();
}

/** Removes every timing and then completes the task: the ledger has no way back to an ordinary one. */
export async function endTaskStanding(
	host: MenuHost,
	task: TaskSummaryView,
	view: StandingView,
) {
	const result = await each(view.schedules, (one) =>
		changeTiming(host, task, view, one.slot, "remove"),
	);
	if ("failure" in result) {
		toast(
			t(
				"Removed {done} of {total} schedules. The task is not completed: {reason}",
				{
					done: result.done,
					total: view.schedules.length,
					reason: reason(result.failure),
				},
			),
			"danger",
		);
		host.refresh();
		return;
	}
	try {
		host.save(
			await host.grant.access<TaskDetailView>(taskPath(task.id), undefined, {
				version: task.version,
				change: { kind: "complete" },
			} satisfies TaskUpdateInput),
		);
		toast(t("Standing work ended."));
	} catch (failure) {
		toast(
			t("All schedules were removed, but the task is not completed: {reason}", {
				reason: reason(failure),
			}),
			"danger",
		);
	}
	host.refresh();
}

/** Starting the room over: its conversation is archived; memory and schedules stay. */
export async function archiveConversation(host: MenuHost, room: string) {
	try {
		await api.startRoomOver(room);
		toast(t("Conversation archived."));
	} catch (failure) {
		toast(messageOf(failure), "danger");
	}
	host.refresh();
}

/** Deletes for good, and says whether it is gone. A refusal is said, and the lists are read again. */
async function destroy(
	host: MenuHost,
	path: string,
	body: unknown,
	conflict: () => string,
): Promise<boolean> {
	try {
		await host.grant.access(path, undefined, body, "DELETE");
		toast(t("Deleted for good."));
		return true;
	} catch (failure) {
		const gone = failure instanceof ApiFailure && failure.status === 404;
		toast(
			conflicts(failure)
				? conflict()
				: gone
					? t("It is not there any more.")
					: messageOf(failure),
			"danger",
		);
		return gone;
	} finally {
		host.refresh();
	}
}

export const deleteTask = (host: MenuHost, task: TaskSummaryView) =>
	destroy(host, taskPath(task.id), { version: task.version }, stale);

export const deleteSegment = (host: MenuHost, segment: Segment) =>
	destroy(
		host,
		// The one route deletes a segment of either list.
		`${segmentPath({ ...segment, kind: "room" })}?${new URLSearchParams({
			generation: segment.generation,
			segment: String(segment.segment),
		})}`,
		undefined,
		() => t("This conversation goes on now, so it cannot be deleted."),
	);
