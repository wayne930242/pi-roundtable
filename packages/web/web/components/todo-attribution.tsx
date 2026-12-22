import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
	TaskTodoActorView,
	TaskTodoAssignmentsView,
	TaskTodoAssignmentView,
	TaskTodoView,
} from "../../src/api-types.ts";
import { useSelector } from "../lib/app-store.ts";
import type { TodoLink } from "../lib/campaign-link.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { useShown } from "../lib/pane.ts";
import { listedCoordinator } from "../lib/primary-chat.ts";
import type { TaskGrant } from "../lib/task-board-reads.ts";
import { todoPath } from "../lib/todo-board.ts";
import { usePages } from "../lib/work-pages.ts";
import { useKnight } from "./campaign-history.tsx";
import { Icon } from "./icons.tsx";

function named(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function validActor(
	actor: TaskTodoActorView | null,
): actor is TaskTodoActorView {
	return (
		actor?.kind === "owner" ||
		((actor?.kind === "coordinator" || actor?.kind === "worker") &&
			named(actor.agent))
	);
}

function useActorName(actor: TaskTodoActorView | null) {
	const agent =
		validActor(actor) && actor.kind !== "owner" ? actor.agent : null;
	const knight = useKnight(agent);
	const coordinator = useSelector((state) => {
		const key = listedCoordinator(state);
		return key ? state.rooms[key]?.view : undefined;
	});
	if (actor?.kind === "owner") return t("You");
	if (!agent) return;
	if (actor?.kind === "coordinator" && coordinator?.name === agent)
		return coordinator.displayName || knight.name;
	return knight.name;
}

export function TodoCreator({ item }: { item: TaskTodoView }) {
	const name = useActorName(item.createdBy);
	const date = when(item.createdAt, useConfig().timeZone);
	return name
		? t("Created by {name} · {date}", { name, date })
		: t("Created {date}", { date });
}

function Assignment({ row }: { row: TaskTodoAssignmentView }) {
	const { timeZone } = useConfig();
	const name = useActorName(row.actor);
	const previous = useKnight(row.previousAssignee);
	const { name: assignee } = useKnight(row.assignee);
	if (!name) return null;
	return (
		<li>
			<Icon name="profile" size={16} />
			<span>
				<time dateTime={row.at}>{when(row.at, timeZone)}</time>{" "}
				{row.previousAssignee === null
					? t("{name} assigned this to-do to {assignee} without waking them.", {
							name,
							assignee,
						})
					: t(
							"{name} reassigned this to-do from {previous} to {assignee} without waking them.",
							{ name, previous: previous.name, assignee },
						)}
			</span>
		</li>
	);
}

// A progress update can skip a revision. The assignees must still connect,
// even at a page boundary, and the newest row must match the authorized item.
function assignmentRows(item: TaskTodoView, pages: TaskTodoAssignmentsView[]) {
	const rows: TaskTodoAssignmentView[] = [];
	for (const page of pages) {
		if (
			!Array.isArray(page.assignments) ||
			typeof page.more !== "boolean" ||
			(page.more && !named(page.cursor)) ||
			(!page.assignments.length && (page.more || rows.length))
		)
			return;
		for (const row of page.assignments) {
			const newer = rows.at(-1);
			if (
				!validActor(row?.actor) ||
				!named(row.assignee) ||
				!Number.isSafeInteger(row.assignmentVersion) ||
				row.assignmentVersion < 1 ||
				!named(row.at) ||
				!Number.isFinite(Date.parse(row.at)) ||
				(row.assignmentVersion === 1
					? row.previousAssignee !== null
					: !named(row.previousAssignee)) ||
				(newer
					? row.assignmentVersion >= newer.assignmentVersion ||
						newer.previousAssignee !== row.assignee
					: row.assignmentVersion !== item.assignmentVersion ||
						row.assignee !== item.assignee)
			)
				return;
			rows.push(row);
		}
	}
	return rows;
}

interface HistoryProps {
	grant: TaskGrant;
	link: TodoLink;
	item: TaskTodoView;
}

/** Mounted only for the selected, readable detail, while it is in view. Neither the rows nor their
 * cursors belong to Files, the results list, or a later authorization. */
export function AssignmentHistory(props: HistoryProps) {
	return useShown() ? <Assignments {...props} /> : null;
}

function Assignments({ grant, link, item }: HistoryProps) {
	const path =
		link.id === item.id ? `${todoPath(link)}/assignments?limit=3` : undefined;
	const { assignmentVersion, assignee } = item;
	const [retry, restart] = useState(0);
	// A live read replaces the detail object even for a progress-only change.
	// Only the same grant, resource and assignment can keep a cursor.
	const paging = useMemo(
		() => ({
			grant,
			path,
			assignmentVersion,
			assignee,
			retry,
			depth: new Map<string, number>(),
		}),
		[grant, path, assignmentVersion, assignee, retry],
	);
	const stream = usePages<TaskTodoAssignmentsView>(grant, paging, path, "");
	const rows =
		stream.failed || !stream.pages.length
			? undefined
			: assignmentRows(item, stream.pages);
	// A failed or inconsistent history can retry from page one only after
	// another successful detail and discussion read.
	const previous = useRef(item);
	const unavailable = !stream.loading && !rows;
	useLayoutEffect(() => {
		if (previous.current !== item && unavailable) restart((n) => n + 1);
		previous.current = item;
	}, [item, unavailable]);
	return (
		<section className="todo-assignments" aria-label={t("Assignment history")}>
			{stream.loading ? (
				<small role="status">{t("Loading…")}</small>
			) : !rows ? (
				<small role="alert">{t("Assignment history unavailable.")}</small>
			) : !rows.length ? (
				<small>{t("No assignments recorded.")}</small>
			) : (
				<>
					<ol>
						{rows.map((row) => (
							<Assignment key={row.assignmentVersion} row={row} />
						))}
					</ol>
					{stream.more && (
						<button
							type="button"
							className="secondary"
							disabled={stream.busy}
							onClick={() => void stream.advance()}
						>
							{t("Load earlier assignments")}
						</button>
					)}
				</>
			)}
		</section>
	);
}
