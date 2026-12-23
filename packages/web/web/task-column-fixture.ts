// A host's side of the task column for its tests: tasks, conversations, scheduled rooms and an
// archive that answer in pages, with the filters the column asks for.
import type {
	ArchivedHistoryEntry,
	RoomView,
	TaskStatusCardView,
	TaskSummaryView,
	WorkReceiver,
	WorkSourceEntry,
} from "../src/api-types.ts";
import { guide, scribe } from "./steady-fixture.tsx";

const DAY = 86_400_000;
/** One time for all rows, so that two of the same day never change places. */
const NOW = Date.now();
export const daysAgo = (days: number) =>
	new Date(NOW - days * DAY).toISOString();

export function aTask(
	id: string,
	days: number,
	over: Partial<TaskSummaryView> = {},
): TaskSummaryView {
	return {
		id,
		title: id,
		assignee: "scribe",
		status: "open",
		description: "",
		handoff: "",
		progress: "",
		version: 1,
		assignmentVersion: 1,
		createdAt: daysAgo(days),
		updatedAt: daysAgo(days),
		sessions: [],
		...over,
	};
}

/** A task with one conversation, `chat:<id>`. */
export const started = (
	id: string,
	days: number,
	over: Partial<TaskSummaryView> = {},
) =>
	aTask(id, days, {
		sessions: [
			{
				taskId: id,
				agent: "scribe",
				conversationId: `chat:${id}`,
				assignmentVersion: 1,
				createdAt: daysAgo(days),
				preview: { text: `Last word of ${id}`, at: daysAgo(days), count: 2 },
			},
		],
		...over,
	});

export const card = (
	id: string,
	status: TaskStatusCardView["status"],
): TaskStatusCardView => ({
	taskId: id,
	conversationId: `chat:${id}`,
	agent: "scribe",
	assignmentVersion: 1,
	status,
	revision: 1,
	placement: 1,
	placedAt: daysAgo(1),
	updatedAt: daysAgo(1),
	readOnly: false,
	title: id,
});

export const schedule = {
	id: 1,
	title: "Weekly report",
	recurrence: { kind: "weekly" as const, time: "09:00", weekdays: ["mon"] },
	nextRun: "2026-12-28T09:00:00Z",
};

let segment = 100;
export function talk(
	name: string,
	displayName: string,
	days: number,
	over: Partial<WorkSourceEntry> = {},
): WorkSourceEntry {
	segment += 1;
	return {
		room: `app:agent.${name}`,
		generation: "b".repeat(64),
		segment,
		message: segment,
		current: true,
		kind: "agent",
		name,
		displayName,
		readOnly: false,
		helper: false,
		schedules: [],
		unread: 0,
		preview: `Last word of ${displayName}`,
		at: daysAgo(days),
		...over,
	};
}

export const filed = (
	name: string,
	displayName: string,
	days: number,
): ArchivedHistoryEntry => {
	segment += 1;
	return {
		room: `app:agent.${name}`,
		generation: "c".repeat(64),
		segment,
		message: segment,
		name,
		displayName,
		helper: false,
		readOnly: true,
		preview: `Filed word of ${displayName}`,
		at: daysAgo(days),
	};
};

/** The room list's view of a conversation. */
export const roomOf = (entry: WorkSourceEntry): RoomView => ({
	...scribe,
	key: entry.room,
	name: entry.name,
	displayName: entry.displayName,
	unread: entry.unread,
});

export interface Board {
	tasks?: TaskSummaryView[];
	cards?: TaskStatusCardView[];
	sources?: WorkSourceEntry[];
	receivers?: WorkReceiver[];
	archive?: ArchivedHistoryEntry[];
	/** How many entries one answer holds. */
	page?: number;
}

export type Answer = (path: string, query: URLSearchParams) => unknown;

/** Reads the board anew for each request, so a test changes what the host knows by changing it. */
export function answering(board: Board): Answer {
	return (path, query) => {
		const size = board.page ?? 25;
		const needle = (query.get("query") ?? "").toLowerCase();
		const start = Number(query.get("cursor") ?? 0);
		const paged = <T extends { at?: string; updatedAt?: string }>(
			name: string,
			all: readonly T[],
		) => {
			const hits = all
				.filter((one) => JSON.stringify(one).toLowerCase().includes(needle))
				.sort((a, b) =>
					(b.at ?? b.updatedAt ?? "").localeCompare(a.at ?? a.updatedAt ?? ""),
				);
			const more = hits.length > start + size;
			return {
				[name]: hits.slice(start, start + size),
				more,
				...(more && { cursor: String(start + size) }),
			};
		};
		if (path === "api/tasks") {
			const status = query.get("status");
			return {
				rules: [{ name: "scribe", displayName: "Blue pencil" }],
				standing: true,
				...paged(
					"tasks",
					(board.tasks ?? []).filter(
						(task) => !status || task.status === status,
					),
				),
			};
		}
		if (path === "api/tasks/status") return { cards: board.cards ?? [] };
		if (path === "api/tasks/sources")
			return paged(
				"entries",
				(board.sources ?? []).filter(
					(one) =>
						!query.has("current") ||
						(one.current && !one.closed && !one.dismissed),
				),
			);
		if (path === "api/tasks/receivers")
			return paged("entries", (board.receivers ?? []) as { at?: string }[]);
		if (path === "api/archive/history")
			return paged("entries", board.archive ?? []);
		const task = board.tasks?.find(
			(one) => path === `api/tasks/${encodeURIComponent(one.id)}`,
		);
		return task && { ...task, history: [] };
	};
}

export const home = guide;
