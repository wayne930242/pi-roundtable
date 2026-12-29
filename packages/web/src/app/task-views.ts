import type { LedgerTask, TaskSummary } from "pi-roundtable";
import type {
	TaskCheckView,
	TaskCreateInput,
	TaskDetailView,
	TaskSummaryView,
	TaskWorkView,
} from "../api-types.ts";
import { optionalText } from "./api-http.ts";
import { timing } from "./standing-routes.ts";
import {
	invalid,
	nextRunOf,
	only,
	sessionView,
	taskUuid,
} from "./task-http.ts";
import { workInput } from "./work-reference.ts";

export function creation(body: Record<string, unknown>): TaskCreateInput {
	only(
		body,
		"title",
		"description",
		"assignee",
		"work",
		"requestId",
		"schedules",
	);
	const { schedules } = body;
	if (schedules !== undefined && !Array.isArray(schedules)) throw invalid();
	return {
		...(body.requestId !== undefined && {
			requestId: taskUuid(body.requestId),
		}),
		...(body.work !== undefined && { work: workInput(body.work) }),
		...(schedules && { schedules: schedules.map(timing) }),
		title: optionalText(body, "title") ?? "",
		description: optionalText(body, "description") ?? "",
		assignee:
			body.assignee === null ? null : (optionalText(body, "assignee") ?? null),
	};
}

/** Never spread a ledger row into the wire format. */
export function checkOf({
	id,
	version,
	request,
	fresh,
	state,
	failure,
	schedules,
	reason,
	review,
}: NonNullable<TaskSummary["check"]>): TaskCheckView {
	return {
		id,
		version,
		fresh,
		state,
		...(request !== undefined && { request }),
		...(failure && { failure }),
		...(schedules && { schedules }),
		...(reason !== undefined && { reason }),
		...(review && {
			review: {
				agent: review.agent,
				taskVersion: review.taskVersion,
				duplicateCheck: review.duplicateCheck,
				document: review.document,
				...(review.assignee !== undefined && { assignee: review.assignee }),
			},
		}),
	};
}

export function summary(
	task: TaskSummary,
	work?: TaskWorkView,
): TaskSummaryView {
	return {
		...(work && { work }),
		id: task.id,
		version: task.version,
		title: task.title,
		description: task.description,
		status: task.status,
		...(task.standingPending && { standingPending: true as const }),
		...(task.standingDecision && { standingDecision: true as const }),
		...(task.standing && {
			standing: true as const,
			...(task.standingReview && { standingReview: task.standingReview }),
		}),
		...nextRunOf(task),
		...(task.check && { check: checkOf(task.check) }),
		assignee: task.assignee,
		assignmentVersion: task.assignmentVersion,
		handoff: task.handoff,
		progress: task.progress,
		createdAt: task.createdAt.toISOString(),
		updatedAt: task.updatedAt.toISOString(),
		sessions: task.sessions.map(sessionView),
	};
}

export function detail(task: LedgerTask, work?: TaskWorkView): TaskDetailView {
	return {
		...summary(task, work),
		history: task.history.map(({ version, at, agent, change }) => ({
			version,
			at: at.toISOString(),
			agent,
			change,
		})),
	};
}
