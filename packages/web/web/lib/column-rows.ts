import type {
	ArchivedHistoryEntry,
	TaskSummaryView,
	WorkReceiver,
	WorkSourceEntry,
} from "../../src/api-types.ts";
import { sourceRoom, type WaitingEntry } from "./approval-index.ts";
import { checked } from "./task-check.ts";
import type { TaskView } from "./task-view.ts";
import { type Ask, askOf } from "./task-words.ts";
import { segmentKey } from "./work-segment.ts";

// What the task column lists, and where each row stands. Everything the lists hold is one row once:
// in the first section that fits it, else in the past.

export const SECTIONS = [
	"waiting",
	"active",
	"deferred",
	"standing",
	"recent",
] as const;
export type Section = (typeof SECTIONS)[number];

/** How long a conversation without a schedule stays among the recent ones. */
const RECENT_MS = 30 * 86_400_000;

export type ColumnRow = {
	key: string;
	/** Its section; none for what is past. */
	section: Section | undefined;
	at: string;
	pin?: number;
	ask?: Ask;
	/** Its knight works on it now, and does not wait on the person. */
	running: boolean;
} & (
	| {
			kind: "task";
			view: TaskView;
			summary: TaskSummaryView;
			/** The conversation that asks for the person. */
			card?: string;
	  }
	| { kind: "room"; entry: WorkSourceEntry }
	| { kind: "archive"; entry: ArchivedHistoryEntry }
	| { kind: "receiver"; entry: WorkReceiver }
);

/** Refusals by what they refused: a list asked for before one of them must not show its row again. */
export type Refusals = ReadonlyMap<string, symbol> | undefined;

/** What the host's lists brought. */
export interface ColumnData {
	tasks: readonly TaskSummaryView[];
	sources: readonly WorkSourceEntry[];
	receivers: readonly WorkReceiver[];
	archive: readonly ArchivedHistoryEntry[];
	/** The refusals known when each list was asked for. */
	asked: { task: Refusals; room: Refusals; archive: Refusals };
}

/** Where cards wait on the person: by the task whose conversation has one, and by the room. */
export interface WaitingPlaces {
	tasks: ReadonlyMap<string, { conversation: string }>;
	rooms: ReadonlyMap<string, Ask>;
}
export function waitingPlaces(entries: readonly WaitingEntry[]): WaitingPlaces {
	const tasks = new Map<string, { conversation: string }>();
	const rooms = new Map<string, Ask>();
	for (const entry of entries) {
		const place = placeOf(entry);
		if (place?.task && !tasks.has(place.task))
			tasks.set(place.task, { conversation: place.conversation });
		if (place?.room && !rooms.has(place.room))
			rooms.set(
				place.room,
				entry.kind === "approval" || entry.card.frame.kind === "approval"
					? "approval"
					: "answer",
			);
	}
	return { tasks, rooms };
}
function placeOf(
	entry: WaitingEntry,
):
	| { task: string; conversation: string; room?: never }
	| { room: string; task?: never }
	| undefined {
	if (entry.kind === "native") return { room: entry.card.room };
	const { approval } = entry;
	if (approval.kind === "managed" && approval.origin.kind === "task")
		return {
			task: approval.origin.taskId,
			conversation: approval.origin.conversationId,
		};
	const room = sourceRoom(approval);
	return room ? { room } : undefined;
}

/** Whether a card to approve waits in this very conversation. */
export const waitsIn = (
	entries: readonly WaitingEntry[],
	conversation: string,
): boolean =>
	entries.some((entry) => {
		const place = placeOf(entry);
		return (
			place !== undefined &&
			"conversation" in place &&
			place.conversation === conversation
		);
	});

/** The cards that no row of the column stands for: one of a fixed entry, or of a room not listed here. */
export function unplaced(
	entries: readonly WaitingEntry[],
	rows: readonly ColumnRow[],
): WaitingEntry[] {
	const shown = new Set(
		rows.flatMap((row) =>
			row.section !== "waiting" || row.kind === "archive"
				? []
				: [row.kind === "task" ? `task:${row.summary.id}` : row.entry.room],
		),
	);
	return entries.filter((entry) => {
		const place = placeOf(entry);
		return !place || !shown.has(place.room ?? `task:${place.task}`);
	});
}

export interface ColumnContext {
	views: readonly TaskView[];
	waiting: WaitingPlaces;
	/** The rooms of the fixed entries, which the header switches between. */
	entries: ReadonlySet<string>;
	/** The rooms the person hid. */
	hidden: ReadonlySet<string>;
	/** The rooms whose knight works now. */
	typing: ReadonlySet<string>;
	/** Every refusal until now. */
	refusals: Refusals;
	now: number;
}

/** Whether a room is out of the list whatever it holds: hidden, or a fixed entry. */
const away = (room: string, { entries, hidden }: ColumnContext) =>
	entries.has(room) || hidden.has(room);

function roomSection(
	entry: WorkSourceEntry,
	context: ColumnContext,
): Section | undefined {
	if (
		!entry.current ||
		entry.closed ||
		entry.dismissed ||
		entry.hidden ||
		away(entry.room, context)
	)
		return;
	if (context.waiting.rooms.has(entry.room)) return "waiting";
	if (entry.schedules.length) return "standing";
	if (Date.parse(entry.at) >= context.now - RECENT_MS) return "recent";
}

function taskRow(
	summary: TaskSummaryView,
	view: TaskView,
	{ waiting }: ColumnContext,
) {
	const open = summary.status === "open";
	const card = open ? waiting.tasks.get(summary.id) : undefined;
	const ask = open
		? askOf({
				state: view.state,
				approval: !!card,
				decision: summary.standingDecision,
				check: summary.check,
			})
		: undefined;
	// What asks is opened where it asks, not at the newest conversation.
	const asks =
		card?.conversation ??
		(ask === "answer" || ask === "failed"
			? view.current.find((chat) => chat.state === view.state)?.conversationId
			: undefined);
	const section: Section | undefined = !open
		? undefined
		: ask
			? "waiting"
			: summary.standing
				? "standing"
				: view.invoked || view.state === "working" || checked(summary)
					? "active"
					: "deferred";
	return {
		key: `task:${summary.id}`,
		kind: "task" as const,
		view,
		summary,
		section,
		at: summary.updatedAt,
		running: open && view.state === "working",
		...(ask && { ask }),
		...(asks !== undefined && { card: asks }),
	};
}

/** Every row the lists hold and may still be read, newest first; a pinned conversation before the others. */
export function columnRows(
	data: ColumnData,
	context: ColumnContext,
): ColumnRow[] {
	const rows = new Map<string, ColumnRow>();
	const works = (room: string) => context.typing.has(room);
	// A list authorizes its own rows only, and not one refused since it was asked.
	const readable = (kind: keyof ColumnData["asked"], key: string) =>
		data.asked[kind]?.get(key) === context.refusals?.get(key);
	const views = new Map(context.views.map((view) => [view.task.id, view]));
	for (const summary of data.tasks) {
		const view = views.get(summary.id);
		if (view && readable("task", `task:${summary.id}`))
			rows.set(`task:${summary.id}`, taskRow(summary, view, context));
	}
	const segments = new Set<string>();
	const segment = (one: {
		room: string;
		generation: string;
		segment: number;
	}) => JSON.stringify([one.room, one.generation, one.segment]);
	for (const entry of data.sources) {
		const key = segmentKey({ ...entry, kind: "room" });
		if (!readable("room", key)) continue;
		segments.add(segment(entry));
		const ask = context.waiting.rooms.get(entry.room);
		const section = roomSection(entry, context);
		rows.set(key, {
			key,
			kind: "room",
			entry,
			section,
			at: entry.at,
			running: section !== "waiting" && entry.current && works(entry.room),
			...(entry.pin !== undefined && { pin: entry.pin }),
			...(section === "waiting" && ask && { ask }),
		});
	}
	for (const entry of data.archive) {
		const key = segmentKey({ ...entry, kind: "archive" });
		if (!readable("archive", key) || segments.has(segment(entry))) continue;
		rows.set(key, {
			key,
			kind: "archive",
			entry,
			section: undefined,
			at: entry.at,
			running: false,
		});
	}
	const current = new Set(
		data.sources.flatMap((one) =>
			one.current ? [JSON.stringify([one.room, one.generation])] : [],
		),
	);
	for (const entry of data.receivers) {
		const id = JSON.stringify([entry.room, entry.generation]);
		if (current.has(id) || away(entry.room, context)) continue;
		const ask = context.waiting.rooms.get(entry.room);
		rows.set(`receiver:${id}`, {
			key: `receiver:${id}`,
			kind: "receiver",
			entry,
			section: ask ? "waiting" : "standing",
			at: "",
			running: !ask && works(entry.room),
			...(ask && { ask }),
		});
	}
	return [...rows.values()].sort(
		(a, b) =>
			(a.pin ?? Number.POSITIVE_INFINITY) -
				(b.pin ?? Number.POSITIVE_INFINITY) || b.at.localeCompare(a.at),
	);
}

/** Whether a row stands for something over: neither in a section nor a fixed entry's own conversation. */
export const isPast = (row: ColumnRow, { entries }: ColumnContext) =>
	!row.section &&
	!(row.kind === "room" && row.entry.current && entries.has(row.entry.room));

/** The rows of each section, for the sections that have any. */
export function inSections(rows: readonly ColumnRow[]) {
	return SECTIONS.flatMap((id) => {
		const held = rows.filter((row) => row.section === id);
		return held.length ? [{ id, rows: held }] : [];
	});
}

/** Newest first; a scheduled room without a message has no time and stands before the rest. */
const newest = (a: ColumnRow, b: ColumnRow) =>
	Number(b.kind === "receiver") - Number(a.kind === "receiver") ||
	b.at.localeCompare(a.at);

/**
 * What the past lists, newest first: everything but the rows the sections have. The lists it is made
 * of are read a page at a time, each by itself, so a row older than what is still unread somewhere
 * waits: shown now, it would move down as that page came in above it.
 */
export function pastRows(
	rows: readonly ColumnRow[],
	context: ColumnContext,
	horizon: string,
): ColumnRow[] {
	return rows
		.filter((row) => isPast(row, context) && row.at >= horizon)
		.sort(newest);
}

/** What a search found in both layers, newest first; of a fixed entry only what was said in it. */
export function foundRows(
	rows: readonly ColumnRow[],
	{ entries }: ColumnContext,
	horizon: string,
	query: string,
): ColumnRow[] {
	const needle = query.toLowerCase();
	return rows
		.filter(
			(row) =>
				(row.kind === "receiver" || row.at >= horizon) &&
				!(
					row.kind === "room" &&
					row.entry.current &&
					entries.has(row.entry.room) &&
					!row.entry.preview.toLowerCase().includes(needle)
				),
		)
		.sort(newest);
}
