import { listPreview } from "../../src/list-preview.ts";
import { openMenu } from "../lib/action-menu.ts";
import type { ColumnRow as Row } from "../lib/column-rows.ts";
import { stamp } from "../lib/format.ts";
import type { MenuSpec } from "../lib/menu-items.ts";
import { useMenuPress } from "../lib/menu-press.ts";
import { translate as t } from "../lib/messages.ts";
import { taskWords } from "../lib/task-view.ts";
import { askWords, standingWords } from "../lib/task-words.ts";
import type { TaskAgent } from "../lib/task-workspace.ts";
import { useTaskConsent } from "../lib/vault-live.ts";
import { Icon } from "./icons.tsx";
import { TaskPortrait } from "./task-index.tsx";
import { mark, scheduleSummary } from "./work-label.tsx";

const PORTRAIT = 38;
/** How much of a text stands before the word a search found in it. */
const LEAD = 14;

type TaskRow = Extract<Row, { kind: "task" }>;

const holds = (text: string | undefined, query: string) =>
	!!query && !!text?.toLowerCase().includes(query.toLowerCase());

/** A text on one line; from just before what was searched for, which else could stand past the cut. */
function excerpt(source: string, query: string) {
	const text = listPreview(source);
	const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
	return at <= LEAD ? text : `…${text.slice(at - LEAD)}`;
}

/** What a task's line says after its knight: what it waits for, else what it is at. */
function taskState(row: TaskRow, zone: string) {
	const { task, state, current } = row.view;
	const progress = listPreview(task.progress ?? "");
	const says = {
		state,
		approval: row.ask === "approval",
		standingDecision: row.summary.standingDecision,
		standingPending: task.standingPending,
		check: task.check,
	};
	if (row.ask) return [taskWords(says)];
	if (row.section === "standing") {
		const count = row.summary.standingSummary?.outstandingCount;
		return [
			taskWords({ ...says, next: standingWords(row.summary, zone) }),
			!!count && t("To-dos: {count}", { count }),
		];
	}
	if (state === "working" && progress) return [progress];
	return [
		taskWords(says),
		state === "paused" &&
			!task.standingPending &&
			(current[0]?.preview || progress),
	];
}

function taskLine(row: TaskRow, query: string, zone: string, consent: boolean) {
	const { task, title, current } = row.view;
	const line = [
		task.assignee?.name,
		...(consent ? [t("Waiting for your consent")] : taskState(row, zone)),
	]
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
		return row.ask
			? askWords(row.ask)
			: scheduleSummary(row.entry.schedules, zone);
	const said = excerpt(row.entry.preview, query);
	const state = () => {
		// What a search found is the line, where the state would push it past the cut.
		if (row.section && holds(said, query)) return [said];
		if (row.ask) return [askWords(row.ask)];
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
 * its time and what is unread. Its height never changes, so a list drawn again keeps its places. A
 * long press, a right click, the Menu key and the ⋯ button open what can be done with it.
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
	/** What the row offers as it is now; none where there is nothing to. */
	menu(row: Row): MenuSpec | undefined;
}) {
	const { row, zone, query = "", unread } = props;
	const press = useMenuPress(async () => props.menu(row));
	const task = row.kind === "task" ? row.view : undefined;
	const entry = row.kind === "task" ? undefined : row.entry;
	const consent = useTaskConsent(task?.task.id);
	const title = task?.title ?? (entry?.displayName || entry?.name || "");
	const line =
		row.kind === "task"
			? taskLine(row, query, zone, consent)
			: roomLine(row, query, zone);
	return (
		<div className="column-item">
			<button
				type="button"
				className="task-row column-row"
				data-tone={row.ask || consent ? "waiting" : undefined}
				aria-current={props.current || undefined}
				{...press}
				onClick={() => props.pick(row)}
			>
				<span
					className="row-face"
					data-live={(!consent && row.running) || undefined}
				>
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
			{props.menu(row) && (
				<button
					type="button"
					className="column-row-more"
					aria-haspopup="menu"
					aria-label={t("Actions for {name}", { name: title })}
					onClick={(event) => {
						const spec = props.menu(row);
						if (!spec) return;
						const box = event.currentTarget.getBoundingClientRect();
						openMenu({
							...spec,
							at: { x: box.right, y: box.bottom },
							ends: true,
							via: "key",
							source: event.currentTarget,
						});
					}}
				>
					<Icon name="more" size={18} />
				</button>
			)}
		</div>
	);
}
