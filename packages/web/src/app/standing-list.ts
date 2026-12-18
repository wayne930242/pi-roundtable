import type { TaskSummary } from "pi-roundtable";
import type { TaskSummaryView, TaskWorkView } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { ownerSession } from "./owner-task.ts";
import { supportsStanding } from "./standing-routes.ts";
import { missing } from "./task-http.ts";
import type { PageAccess } from "./task-pages.ts";
import { supportsTodos } from "./todo-routes.ts";

/** Never send hidden sources, lookahead rows or an unpinned legacy list to the
 * aggregate reader. Keep the original task order and login across the read. */
export async function standingList(
	request: Request,
	admission: Authenticated,
	access: PageAccess,
	origin: string | undefined,
	tasks: TaskSummary[],
	work: Map<string, TaskWorkView> | undefined,
	project: (task: TaskSummary, work?: TaskWorkView) => TaskSummaryView,
) {
	const visible = tasks.filter((task) => !task.work || work?.has(task.id));
	const { book, recheck } = access;
	const from = request.headers.get("origin");
	const taskIds = visible
		.filter((t) => t.standing && t.status === "open")
		.map((t) => t.id);
	if (
		!taskIds.length ||
		!origin ||
		(from !== null && from !== origin) ||
		request.headers.get("x-task-principal") !==
			encodeURIComponent(admission.visitor.principal.id) ||
		!supportsStanding(book) ||
		!supportsTodos(book) ||
		!book.ownerStandingRows
	)
		return visible.map((t) => project(t, work?.get(t.id)));

	const drafts = access.handoffs();
	const veto = () => access.veto() || request.signal.aborted;
	await recheck();
	if (veto()) throw missing();
	const rows = await book.ownerStandingRows({
		taskIds,
		checkSession: ownerSession(admission),
		veto,
	});
	const byTask = new Map(rows.map((row) => [row.taskId, row]));
	// A draft can lose its source while counters are read. Do not reuse a
	// stale source grant, even if the task revision itself hasn't changed.
	if (work) work = await recheck(() => drafts.views(visible));
	else await recheck();
	if (veto()) throw missing();
	return visible.flatMap((task) => {
		const source = work?.get(task.id);
		if (task.work && !source) return [];
		const view = project(task, source);
		const row = byTask.get(task.id);
		if (
			task.standing &&
			task.status === "open" &&
			row?.version === task.version
		) {
			const { nextRun, timeZone, scheduleCount, outstandingCount } = row;
			view.nextRun = nextRun?.toISOString() ?? null;
			view.standingSummary = { timeZone, scheduleCount, outstandingCount };
		}
		return [view];
	});
}
