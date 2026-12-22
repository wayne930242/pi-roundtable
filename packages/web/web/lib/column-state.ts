import { useRef, useSyncExternalStore } from "react";
import type { TaskStatusCardView, TasksView } from "../../src/api-types.ts";
import { useSelector } from "./app-store.ts";
import { useWaiting } from "./approvals.ts";
import { type PagedRead, useColumnPages } from "./column-pages.ts";
import {
	type ColumnContext,
	type ColumnData,
	type ColumnRow,
	columnRows,
	foundRows,
	inSections,
	isPast,
	pastRows,
	unplaced,
	waitingPlaces,
} from "./column-rows.ts";
import { useConfig } from "./config.ts";
import { conversationEntries } from "./primary-chat.ts";
import { workspaceTasks } from "./task-board-model.ts";
import type { useTaskBook } from "./task-board-reads.ts";
import type { TaskGrant } from "./task-grant.ts";
import { statusKnown } from "./task-status.ts";
import { taskView } from "./task-view.ts";
import { useWorkVisit } from "./work-return.ts";

/** The last answer that was whole, and what it answered. Until the next one the column draws this one. */
interface Settled {
	grant: TaskGrant;
	book: TasksView;
	cards: readonly TaskStatusCardView[];
	data: ColumnData;
}
interface SettledRest {
	grant: TaskGrant;
	query: string;
	data: PagedRead;
}

/** A list the past or a search shows, as far as it was read. */
export interface OpenList {
	rows: ColumnRow[];
	/** What the rows answer: the search, or nothing for the past. */
	query: string;
	past(row: ColumnRow): boolean;
	more: boolean;
	failed: boolean;
	/** Nothing is on its way, so another page can be asked for. */
	still: boolean;
	advance(): void;
}

const noop = () => () => {};

/**
 * The rows of the task column. The tasks, the conversations, the scheduled rooms, the cards and the
 * list of entries each arrive alone, and a column drawn from the first of them would show rows that
 * the next one takes away or moves. So it is drawn once all of them have answered, and again with
 * each answer that is whole; what changes under it by itself (who works, what waits, what may no
 * longer be read) shows at once.
 */
export function useColumn(
	data: ReturnType<typeof useTaskBook>,
	query: string,
	past: boolean,
	running: ReadonlySet<string>,
) {
	const { timeZone } = useConfig();
	const board = useWorkVisit()?.memory.board;
	const refusals = useSyncExternalStore(
		board?.changed.subscribe ?? noop,
		() => board?.revocations,
	);
	const listed = useSelector((state) => state.listed);
	const entries = useSelector((state) =>
		conversationEntries(state).map((view) => view.key),
	);
	const hidden = useSelector((state) => state.hidden);
	const typing = useSelector((state) =>
		Object.keys(state.rooms).filter((key) => state.rooms[key]?.typing),
	);
	const cards = useWaiting();
	const pages = useColumnPages(data, query, past);
	const { grant, book } = data;

	const held = useRef<Settled>(undefined);
	const heldRest = useRef<SettledRest>(undefined);
	const { sections, rest } = pages;
	if (
		book &&
		!data.checking &&
		listed &&
		sections.ready &&
		!sections.failed &&
		statusKnown(data.cards)
	)
		held.current = { grant, book, cards: data.cards, data: sections };
	// Another connection may read something else, so nothing of the last one is drawn under it.
	const now = held.current?.grant === grant ? held.current : undefined;
	if (now && rest.ready && !rest.failed)
		heldRest.current = { grant, query, data: rest };
	const then = heldRest.current;
	const open =
		now && then?.grant === grant && (query ? then.query : past && !then.query)
			? then
			: undefined;

	function draw({ book, cards: status }: Settled, read: ColumnData) {
		const context: ColumnContext = {
			views: workspaceTasks(
				{ ...book, tasks: [...read.tasks] },
				status,
				undefined,
				timeZone,
				running,
			).map((task) => taskView(task, "manager")),
			waiting: waitingPlaces(cards),
			entries: new Set(entries),
			hidden: new Set(hidden),
			typing: new Set(typing),
			refusals,
			now: Date.now(),
		};
		return { context, rows: columnRows(read, context) };
	}
	const top = now && draw(now, now.data);
	const current = new Set(
		top?.rows.flatMap((row) => (row.section ? [row.key] : [])),
	);
	let list: OpenList | undefined;
	if (now && open) {
		const { context, rows } = draw(now, open.data);
		const { horizon } = open.data;
		list = {
			query: open.query,
			// A row the sections took since the past was read is there, and not here too.
			rows: open.query
				? foundRows(rows, context, horizon, open.query)
				: pastRows(rows, context, horizon).filter(
						(row) => !current.has(row.key),
					),
			past: (row) => isPast(row, context),
			more: rest.more,
			failed: rest.failed,
			still: rest.ready && !rest.busy && !rest.failed && open.query === query,
			advance: rest.advance,
		};
	}
	return {
		book: now?.book,
		/** The sections that hold a row; none until everything has answered. */
		sections: top && inSections(top.rows),
		/** The cards that wait and that no row stands for. */
		cards: top ? unplaced(cards, top.rows) : [],
		list,
		failed: sections.failed || rest.failed || (data.failed && !now),
		refresh: pages.refresh,
	};
}
