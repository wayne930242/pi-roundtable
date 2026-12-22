import type {
	StandingScheduleInput,
	StandingScheduleReceipt,
	TaskDraftStartInput,
	TaskSessionView,
	TaskSummaryView,
	TaskTurnView,
} from "../../src/api-types.ts";
import { campaignKey } from "./campaign-link.ts";
import { prepared, taskPath } from "./task-board-model.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import { targetKey } from "./task-view.ts";
import type { TaskTarget } from "./task-workspace.ts";

interface Actions {
	current(): boolean;
	authorized(key: string): boolean;
	once(key: string, write: () => Promise<boolean>): Promise<boolean>;
	save(task: TaskSummaryView): boolean;
	/** The host has the handoff of a turn that failed, and the page's card says that it did. */
	kept(link: TaskSessionView): Promise<boolean>;
	/** Finds the campaign of a start that brought no answer. */
	unnamed(source: TaskSummaryView): (failure: unknown) => Promise<TaskTurnView>;
	select(link: TaskTarget, key?: string): void;
}

/** Use the board's locks across route changes. Only a receipt can name the new
 * conversation; a concurrent scheduled dispatch might also have arrived. */
export function standingWrites(
	{
		grant,
		task,
		standingOverview,
		steady,
		failed,
	}: ReturnType<typeof useTaskBook>,
	{ current, authorized, once, save, select, kept, unnamed }: Actions,
) {
	if (
		!(standingOverview || steady) ||
		failed ||
		!task?.standing ||
		task.status !== "open"
	)
		return;
	const { id, version, assignmentVersion } = task;
	const path = `${taskPath(id)}/standing`;
	const valid = () => current() && authorized(`task:${id}`);
	return {
		change(
			confirmation: string,
			slot: number,
			action: StandingScheduleReceipt["action"],
		) {
			if (!valid()) return;
			return once(`schedule:${id}`, async () => {
				const result = await grant.access<StandingScheduleReceipt>(
					`${path}/schedules/${slot}/${action}`,
					undefined,
					{
						id: confirmation,
						taskVersion: version,
					} satisfies StandingScheduleInput,
				);
				return result.slot === slot && result.action === action;
			});
		},
		repeat(visible: () => boolean) {
			if (!task.work?.initial || !valid()) return;
			return once(`opening:${id}`, async () => {
				const result = await grant
					.access<TaskTurnView>(`${path}/start`, undefined, {
						version,
						assignmentVersion,
						requestId: crypto.randomUUID(),
					} satisfies TaskDraftStartInput)
					.catch(unnamed(task));
				const next = prepared(task, result);
				if (!next || !authorized(targetKey(result.session)) || !save(next))
					return false;
				const failed =
					result.status === "failed" && (await kept(result.session));
				if ((result.status === "answered" || failed) && visible() && valid())
					select(
						result.session,
						steady ? undefined : campaignKey(id, result.session.conversationId),
					);
				return (
					failed || result.status === "answered" || result.status === "stopped"
				);
			});
		},
	};
}
