import { useMemo, useState } from "react";
import type {
	ArchivedHistoryView,
	TasksView,
	WorkReceiversView,
	WorkSourcesView,
} from "../../src/api-types.ts";
import type { ColumnData } from "./column-rows.ts";
import { mergeBook } from "./task-board-model.ts";
import { listing, type useTaskBook } from "./task-board-reads.ts";
import { usePages, useWorkRevision } from "./work-pages.ts";

/** The open tasks. The task book of the steady shell reads the head of them, and the column the rest. */
export const openListing = "tasks?previews=1&limit=100&status=open";

/** One of the column's reads: what the host said, and whether it is all there. */
export interface ColumnRead extends ColumnData {
	/** Every list of it has answered under this grant. */
	ready: boolean;
	failed: boolean;
}

/** The lists the past and a search go through a page at a time. */
export interface PagedRead extends ColumnRead {
	more: boolean;
	busy: boolean;
	/** The time down to which every list was read; one may still bring rows newer than an older one. */
	horizon: string;
	/** Reads the next page of each list that holds older rows back. */
	advance(): void;
}

/** Later than any time: a list that goes on and has not shown a row yet holds all of them back. */
const NOT_YET = "~";

/**
 * What the task column of the steady shell reads. Its sections need every open task, the segment
 * each open room continues, and the scheduled rooms without one, so those are read to their end at
 * once. Everything else is read only for the past, or for a search, which goes over all of it.
 */
export function useColumnPages(
	{
		grant,
		denied,
		listed: first,
		origins,
	}: Pick<
		ReturnType<typeof useTaskBook>,
		"grant" | "denied" | "listed" | "origins"
	>,
	needle: string,
	past: boolean,
) {
	const { cause, refresh } = useWorkRevision();
	const [every] = useState(() => new Map<string, number>());
	const whole = useMemo(
		() => ({ cause, depth: every, whole: true as const }),
		[cause, every],
	);
	// The task book's new snapshot starts the rest of the open tasks.
	const head = useMemo(
		() => ({ head: first, depth: every, whole: true as const }),
		[first, every],
	);
	const open = usePages<TasksView>(
		grant,
		head,
		!denied && first ? openListing : undefined,
		"",
		undefined,
		origins.begin,
	);
	const rooms = usePages<WorkSourcesView>(
		grant,
		whole,
		denied ? undefined : "tasks/sources?limit=100&current=1",
		"",
	);
	const scheduled = usePages<WorkReceiversView>(
		grant,
		whole,
		denied ? undefined : "tasks/receivers?limit=100",
		"",
	);

	const wanted = !denied && (past || !!needle);
	// Another search, or the past opened anew, starts at its first page.
	// biome-ignore lint/correctness/useExhaustiveDependencies: they name the walk
	const depth = useMemo(() => new Map<string, number>(), [needle, past]);
	const paged = useMemo(() => ({ cause, depth }), [cause, depth]);
	const ledger = usePages<TasksView>(
		grant,
		paged,
		wanted ? listing : undefined,
		needle,
		undefined,
		origins.begin,
	);
	const sources = usePages<WorkSourcesView>(
		grant,
		paged,
		wanted ? "tasks/sources?limit=25" : undefined,
		needle,
	);
	const archive = usePages<ArchivedHistoryView>(
		grant,
		paged,
		wanted ? "archive/history?limit=25" : undefined,
		needle,
	);
	// These carry no time to page by, and are few.
	const waiting = usePages<WorkReceiversView>(
		grant,
		whole,
		wanted && needle ? "tasks/receivers?limit=100" : undefined,
		needle,
	);

	const tasks = (pages: TasksView[]) => [
		...new Map(
			pages.flatMap((page) =>
				mergeBook(undefined, page).tasks.map(
					(task) => [task.id, origins.project(task)] as const,
				),
			),
		).values(),
	];
	const entries = <T>(pages: { entries: T[] }[]) =>
		pages.flatMap((page) => page.entries);
	const older = tasks(ledger.pages);
	const segments = entries(sources.pages);
	const filed = entries(archive.pages);
	const walks = [
		{ stream: ledger, last: older.at(-1)?.updatedAt },
		{ stream: sources, last: segments.at(-1)?.at },
		{ stream: archive, last: filed.at(-1)?.at },
	].map(({ stream, last }) => ({
		stream,
		to: stream.more ? (last ?? NOT_YET) : "",
	}));
	const horizon = walks.reduce((top, { to }) => (to > top ? to : top), "");
	const now = [open, rooms, scheduled];
	const then = [ledger, sources, archive, waiting];
	const sections: ColumnRead = {
		tasks: tasks(open.pages),
		sources: entries(rooms.pages),
		receivers: entries(scheduled.pages),
		archive: [],
		asked: {
			task: open.revocations,
			room: rooms.revocations,
			archive: undefined,
		},
		ready: !!first && now.every((one) => !one.loading && !one.busy),
		failed: now.some((one) => one.failed),
	};
	const rest: PagedRead = {
		tasks: older,
		sources: segments,
		receivers: entries(waiting.pages),
		archive: filed,
		asked: {
			task: ledger.revocations,
			room: sources.revocations,
			archive: archive.revocations,
		},
		ready: wanted && then.every((one) => !one.loading),
		failed: then.some((one) => one.failed),
		more: then.some((one) => one.more),
		busy: then.some((one) => one.busy),
		horizon,
		advance() {
			for (const { stream, to } of walks)
				if (stream.more && to === horizon) void stream.advance();
		},
	};
	return { sections, rest, refresh };
}
