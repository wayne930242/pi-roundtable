import type {
	ArchivedHistoryEntry,
	ArchivedSegment,
	TaskSummaryView,
	WorkReceiver,
	WorkSourceEntry,
} from "../../src/api-types.ts";
import type { TaskView } from "./task-view.ts";
import type { WorkPages } from "./work-pages.ts";
import { segmentKey } from "./work-segment.ts";

export type WorkRow = {
	key: string;
	group: "active" | "deferred" | "regular" | "past";
	parent?: string;
	at: string;
	pin?: number;
	branches: WorkRow[];
	records: WorkRow[];
} & (
	| {
			kind: "task";
			view: TaskView;
			standing?: Pick<TaskSummaryView, "nextRun" | "standingSummary">;
	  }
	| { kind: "room"; entry: WorkSourceEntry }
	| { kind: "archive"; entry: ArchivedHistoryEntry }
	| { kind: "receiver"; entry: WorkReceiver }
);

/** Never infer a relationship from titles, agent names, or the current segment. An
 * unmatched child remains reachable even if its parent isn't in this search/page. */
export function workTree(
	pages: WorkPages,
	views: TaskView[],
	separate = false,
) {
	const rows = new Map<string, WorkRow>();
	const conversations = new Map<string, string>();
	const segments = new Map<string, string>();
	const segmentId = ({ room, generation, segment }: ArchivedSegment) =>
		JSON.stringify([room, generation, segment]);
	const destinations = new Set<string>();
	// Omit sources before attaching task branches: their children stay reachable as roots.
	const historyOnly = separate && !pages.query.trim();
	for (const entry of pages.sources) {
		if (historyOnly && !pages.past) continue;
		if (
			!pages.past &&
			!pages.query &&
			(entry.hidden || entry.dismissed || !entry.current)
		)
			continue;
		const key = segmentKey({ ...entry, kind: "room" });
		if (!pages.visible("room", key)) continue;
		if (entry.current)
			destinations.add(JSON.stringify([entry.room, entry.generation]));
		segments.set(segmentId(entry), key);
		rows.set(key, {
			key,
			entry,
			kind: "room",
			group: historyOnly
				? "past"
				: entry.current && !entry.readOnly && entry.schedules.length
					? "regular"
					: !entry.current || entry.dismissed || entry.hidden || entry.closed
						? "past"
						: "active",
			at: entry.at,
			pin: entry.pin,
			branches: [],
			records: [],
		});
	}
	for (const entry of pages.archive) {
		const key = segmentKey({ ...entry, kind: "archive" });
		if (!pages.visible("archive", key) || segments.has(segmentId(entry)))
			continue;
		segments.set(segmentId(entry), key);
		rows.set(key, {
			key,
			entry,
			kind: "archive",
			group: "past",
			at: entry.at,
			branches: [],
			records: [],
		});
	}
	for (const entry of pages.receivers) {
		if (historyOnly && !pages.past) continue;
		const id = JSON.stringify([entry.room, entry.generation]);
		if (destinations.has(id)) continue;
		const key = `receiver:${id}`;
		rows.set(key, {
			key,
			entry,
			kind: "receiver",
			group: historyOnly ? "past" : "regular",
			at: "",
			branches: [],
			records: [],
		});
	}
	const summaries = new Map(pages.tasks.map((task) => [task.id, task]));
	for (const view of views) {
		const task = summaries.get(view.task.id);
		if (!task || (view.group === "past" && !pages.past)) continue;
		const key = `task:${task.id}`;
		if (!pages.visible("task", key)) continue;
		for (const session of task.sessions)
			conversations.set(JSON.stringify([task.id, session.conversationId]), key);
		rows.set(key, {
			key,
			view,
			kind: "task",
			...(task.standing && {
				standing: {
					nextRun: task.nextRun,
					standingSummary: task.standingSummary,
				},
			}),
			group:
				task.status !== "open"
					? "past"
					: task.standing
						? "regular"
						: view.invoked
							? "active"
							: view.group,
			at: task.updatedAt,
			branches: [],
			records: [],
		});
	}
	for (const row of rows.values()) {
		if (row.kind === "task") {
			const link = summaries.get(row.view.task.id)?.work?.source;
			// A promoted branch has its own entry. Keep the source link on its overview.
			if (link && row.group !== "regular")
				row.parent =
					link.kind === "task"
						? conversations.get(
								JSON.stringify([link.taskId, link.conversationId]),
							)
						: historyOnly
							? undefined
							: segmentKey(link);
		} else if (row.kind !== "receiver" && row.entry.parent)
			row.parent = segments.get(segmentId(row.entry.parent));
	}
	const roots: WorkRow[] = [];
	for (const row of rows.values()) {
		const parent = row.parent && rows.get(row.parent);
		if (!parent) {
			roots.push(row);
			continue;
		}
		// Bad origin cycles must not hide the only path to a row.
		const seen = new Set([row.key]);
		let node: WorkRow | undefined = parent;
		while (node && !seen.has(node.key)) {
			seen.add(node.key);
			node = node.parent ? rows.get(node.parent) : undefined;
		}
		if (node) roots.push(row);
		else (row.kind === "task" ? parent.branches : parent.records).push(row);
	}
	return roots.sort(
		(a, b) =>
			(a.pin ?? Infinity) - (b.pin ?? Infinity) || b.at.localeCompare(a.at),
	);
}
