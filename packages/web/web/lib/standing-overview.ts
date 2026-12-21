import { useCallback, useMemo, useState } from "react";
import type {
	CampaignHistoryView,
	StandingView,
	TaskSummaryView,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { campaignPath } from "./campaign-history.ts";
import { translate as t } from "./messages.ts";
import { taskPath } from "./task-board-model.ts";
import { type TaskGrant, useRead } from "./task-board-reads.ts";
import { useHandoff } from "./work-handoff.ts";
import { useWorkVisit } from "./work-return.ts";

/** A timing without a next run isn't evidence of execution: a reassignment or
 * closed task also suppresses the time. Never rebuild removed slots from settings. */
function checked(view: StandingView, id: string) {
	const { settings, schedules } = view;
	if (
		settings.taskId !== id ||
		!settings.id ||
		!settings.assignee ||
		!settings.document.trim() ||
		!settings.timeZone ||
		!Array.isArray(schedules)
	)
		throw new ApiFailure(t("Task unavailable."));
	new Intl.DateTimeFormat(undefined, { timeZone: settings.timeZone });
	const slots = new Set<number>();
	let next: string | null = null;
	for (const {
		slot,
		nextRun,
		paused,
		recurrence,
		timeZone,
		campaignNumber,
	} of schedules) {
		if (
			!Number.isSafeInteger(slot) ||
			slot < 0 ||
			slots.has(slot) ||
			!settings.schedules[slot] ||
			timeZone !== settings.timeZone ||
			!recurrence.time ||
			typeof paused !== "boolean" ||
			(campaignNumber !== undefined &&
				(!Number.isSafeInteger(campaignNumber) ||
					campaignNumber < 1 ||
					nextRun !== null ||
					recurrence.kind !== "once" ||
					settings.schedules[slot]?.kind !== "once")) ||
			(nextRun !== null && (paused || !Number.isFinite(Date.parse(nextRun))))
		)
			throw new ApiFailure(t("Task unavailable."));
		slots.add(slot);
		if (nextRun && (!next || Date.parse(nextRun) < Date.parse(next)))
			next = nextRun;
	}
	if (next !== view.nextRun) throw new ApiFailure(t("Task unavailable."));
	return view;
}

export function confirmedAssignment(task: TaskSummaryView, view: StandingView) {
	return (
		task.assignee === view.settings.assignee &&
		task.assignmentVersion === view.settings.assignmentVersion
	);
}

/** A one-time start can match the closing without matching the standing brief. */
export function useCampaignRepeat(
	task: TaskSummaryView,
	grant: TaskGrant,
	cause: object,
	supportsStanding: boolean,
) {
	const assignable = useHandoff()?.rules.some((r) => r.name === task.assignee);
	const needsBrief = !!task.standing && !!task.work;
	const { view } = useStandingOverview(
		task,
		grant,
		cause,
		false,
		needsBrief && supportsStanding,
	);
	return (
		!!assignable &&
		(!needsBrief ||
			(supportsStanding && !!view && confirmedAssignment(task, view)))
	);
}

export function useStandingOverview(
	task: TaskSummaryView,
	grant: TaskGrant,
	cause: object,
	campaigns: boolean,
	enabled = true,
) {
	const { id, version, assignmentVersion } = task;
	const board = useWorkVisit()?.memory.board;
	const token = board?.revocations.get(`task:${id}`);
	const [revision, update] = useState(0);
	const scope = useMemo(
		() => ({ grant, id, version, assignmentVersion, token, revision }),
		[grant, id, version, assignmentVersion, token, revision],
	);
	const [held, set] = useState<{ scope: typeof scope; view: StandingView }>();
	const load = useCallback(
		async (signal: AbortSignal) => ({
			scope,
			view: checked(
				await grant.access<StandingView>(`${taskPath(id)}/standing`, signal),
				id,
			),
		}),
		[scope, grant, id],
	);
	const failed = useRead(grant, cause, enabled ? load : undefined, set);
	const [count, record] = useState<{ scope: typeof scope; total: number }>();
	const countCampaigns = useCallback(
		async (signal: AbortSignal) => {
			const { total } = await grant.access<CampaignHistoryView>(
				`${campaignPath(id)}?limit=1`,
				signal,
			);
			return { scope, total };
		},
		[scope, grant, id],
	);
	const unavailable = useRead(
		grant,
		cause,
		campaigns ? countCampaigns : undefined,
		record,
	);
	return {
		failed,
		view: !failed && held?.scope === scope ? held.view : undefined,
		total:
			campaigns &&
			!unavailable &&
			count?.scope === scope &&
			Number.isSafeInteger(count.total) &&
			count.total >= 0
				? count.total
				: undefined,
		refresh: () => update((n) => n + 1),
	};
}
