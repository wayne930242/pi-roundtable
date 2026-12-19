import type { TaskSummary } from "pi-roundtable";
import type { TaskSummaryView, TaskWorkView } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { sessionCheck } from "./owner-task.ts";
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
	project: (task: TaskSummary, work?: TaskWorkView) => TaskSummaryView,
	tasks: TaskSummary[],
	work: Map<string, TaskWorkView> | undefined,
	lookahead?: TaskSummary,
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
		return {
			tasks: visible.map((t) => project(t, work?.get(t.id))),
			more: !!lookahead,
		};

	const drafts = access.handoffs();
	const veto = () => access.veto() || request.signal.aborted;
	await recheck();
	if (veto()) throw missing();
	const rows = await book.ownerStandingRows({
		taskIds,
		checkSession: sessionCheck(admission),
		veto,
	});
	const byTask = new Map(rows.map((row) => [row.taskId, row]));
	// Losing the lookahead's source here also invalidates the claim that
	// another page exists. Recheck it with the rows, never count its items.
	if (work)
		work = await drafts.views(
			lookahead ? [...visible, lookahead] : visible,
			access,
		);
	else await recheck();
	if (veto()) throw missing();
	const shown = visible.flatMap((task) => {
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
	return {
		tasks: shown,
		more: !!lookahead && (!lookahead.work || !!work?.has(lookahead.id)),
	};
}
