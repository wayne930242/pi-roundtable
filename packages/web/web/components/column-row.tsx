import { listPreview } from "../../src/list-preview.ts";
import type { ColumnRow as Row } from "../lib/column-rows.ts";
import { stamp, when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { stateLabel } from "../lib/task-view.ts";
import type { TaskAgent } from "../lib/task-workspace.ts";
import { TaskPortrait } from "./task-index.tsx";
import { mark, scheduleSummary } from "./work-label.tsx";

const PORTRAIT = 38;
/** How much of a text stands before the word a search found in it. */
const LEAD = 14;

type TaskRow = Extract<Row, { kind: "task" }>;

const asks = (ask: NonNullable<Row["ask"]>) =>
	({
		answer: t("Waiting for your answer"),
		approval: t("Waiting for your approval"),
		decision: t("Your decision"),
	})[ask];

const holds = (text: string | undefined, query: string) =>
	!!query && !!text?.toLowerCase().includes(query.toLowerCase());

/** A text on one line; from just before what was searched for, which else could stand past the cut. */
function excerpt(source: string, query: string) {
	const text = listPreview(source);
	const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
	return at <= LEAD ? text : `…${text.slice(at - LEAD)}`;
}

function standing(
	{ nextRun, standingSummary: held }: TaskRow["summary"],
	zone: string,
) {
	return [
		nextRun
			? t("next {when}", { when: when(nextRun, held?.timeZone ?? zone) })
			: nextRun === null
				? t("No next run")
				: t("Standing task"),
		!!held?.outstandingCount &&
			t("To-dos: {count}", { count: held.outstandingCount }),
	];
}

/** What a task's line says after its knight: what it waits for, else what it is at. */
function taskState(row: TaskRow, zone: string) {
	const { task, state, current } = row.view;
	const progress = listPreview(task.progress ?? "");
	if (row.ask) return [asks(row.ask)];
	if (row.section === "standing") return standing(row.summary, zone);
	if (state === "working") return [progress || stateLabel(state)];
	if (task.standingPending) return [t("Standing request pending")];
	if (state === "paused") return [t("Idle"), current[0]?.preview || progress];
	return [stateLabel(state)];
}

function taskLine(row: TaskRow, query: string, zone: string) {
	const { task, title, current } = row.view;
	const line = [task.assignee?.name, ...taskState(row, zone)]
		.filter(Boolean)
		.join(" · ");
	if (holds(title, query) || holds(line, query)) return excerpt(line, query);
	const hit = [
		current[0]?.preview,
		task.progress,
		task.description,
		task.handoff,
	].find((text) => holds(text, query));
	return hit ? excerpt(hit, query) : line;
}

function roomLine(row: Exclude<Row, TaskRow>, query: string, zone: string) {
	if (row.kind === "receiver")
		return row.ask ? asks(row.ask) : scheduleSummary(row.entry.schedules, zone);
	const said = excerpt(row.entry.preview, query);
	const state = () => {
		// What a search found is the line, where the state would push it past the cut.
		if (row.section && holds(said, query)) return [said];
		if (row.ask) return [asks(row.ask)];
		if (row.kind === "archive") return [t("Archived"), said];
		const { entry } = row;
		if (row.section === "standing")
			return [scheduleSummary(entry.schedules, zone)];
		if (entry.dismissed) return [t("Dismissed"), said];
		if (!entry.current) return [t("Earlier conversation"), said];
		return [entry.hidden && t("Hidden"), said];
	};
	return state().filter(Boolean).join(" · ");
}

/**
 * One row of the task column: who, what it is called, one line on how it stands, and at the right
 * its time and what is unread. Its height never changes, so a list drawn again keeps its places.
 */
export function ColumnItem(props: {
	row: Row;
	agent(name: string): TaskAgent;
	zone: string;
	/** What was searched for, marked where it stands. */
	query?: string;
	unread?: number;
	/** Says that the row is past, where a list holds both. */
	past?: boolean;
	current: boolean;
	pick(row: Row): void;
}) {
	const { row, zone, query = "", unread } = props;
	const task = row.kind === "task" ? row.view : undefined;
	const entry = row.kind === "task" ? undefined : row.entry;
	const title = task?.title ?? (entry?.displayName || entry?.name || "");
	const line =
		row.kind === "task"
			? taskLine(row, query, zone)
			: roomLine(row, query, zone);
	return (
		<button
			type="button"
			className="task-row column-row"
			data-tone={row.ask && "waiting"}
			aria-current={props.current || undefined}
			onClick={() => props.pick(row)}
		>
			<span className="row-face" data-live={row.running || undefined}>
				<TaskPortrait
					agent={task ? task.task.assignee : props.agent(entry?.name ?? "")}
					size={PORTRAIT}
				/>
			</span>
			<span className="row-text">
				<strong>{mark(title, query)}</strong>
				<small>{mark(line, query)}</small>
			</span>
			<span className="row-end">
				{row.at && <time dateTime={row.at}>{stamp(row.at, zone)}</time>}
				{props.past && <span className="row-past">{t("Past")}</span>}
				{!!unread && (
					<span className="work-unread">{unread > 99 ? "99+" : unread}</span>
				)}
			</span>
		</button>
	);
}
