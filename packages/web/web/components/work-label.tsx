import type { StandingRequestView, WorkSchedule } from "../../src/api-types.ts";
import { listPreview } from "../../src/list-preview.ts";
import { useConfig } from "../lib/config.ts";
import { stamp, when } from "../lib/format.ts";
import { plural, translate as t } from "../lib/messages.ts";
import { stateLabel, taskWords } from "../lib/task-view.ts";
import { schedulesOf } from "../lib/work-segment.ts";
import type { WorkRow } from "../lib/work-tree.ts";
import { describeRecurrence, ScheduleToggle } from "../pages/schedules.tsx";
import { Icon } from "./icons.tsx";

export function scheduleSummary(schedules: WorkSchedule[], zone: string) {
	const next = schedules
		.map((s) => s.nextRun)
		.filter(Boolean)
		.sort()[0];
	return [
		plural(schedules.length, "{count} schedule", "{count} schedules"),
		next
			? t("next {when}", { when: when(next, zone) })
			: schedules.length && t("Paused"),
	]
		.filter(Boolean)
		.join(" · ");
}
export function ScheduleList({
	schedules,
	refresh,
	cancel,
}: {
	schedules: WorkSchedule[];
	refresh?: () => void;
	/** Asks to cancel one for good, where the list offers it. */
	cancel?: (schedule: WorkSchedule) => void;
}) {
	const { timeZone } = useConfig();
	return (
		<ul className="work-reports">
			{schedules.map((s) => (
				<li key={s.id}>
					<span>{describeRecurrence(s.recurrence)}</span>
					<strong>{s.title}</strong>
					<time dateTime={s.nextRun ?? undefined}>
						{s.nextRun
							? t("next {when}", { when: when(s.nextRun, timeZone) })
							: t("Paused")}
					</time>
					{refresh && <ScheduleToggle schedule={s} refresh={refresh} />}
					{cancel && (
						<button
							type="button"
							className="secondary"
							aria-label={t("Cancel {title}", { title: s.title })}
							onClick={() => cancel(s)}
						>
							{t("Cancel schedule")}
						</button>
					)}
				</li>
			))}
		</ul>
	);
}

/** The schedules of a conversation as one line that opens on their list. */
export function ScheduleFold({
	schedules,
	open,
}: {
	schedules: WorkSchedule[];
	open?: boolean;
}) {
	const { timeZone } = useConfig();
	return (
		<details className="work-schedules" open={open}>
			<summary>
				<Icon name="schedules" size={18} />
				<span>{scheduleSummary(schedules, timeZone)}</span>
				<Icon name="chevron" size={16} />
			</summary>
			<ScheduleList schedules={schedules} />
		</details>
	);
}

export function mark(text: string, query: string) {
	const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
	return at < 0 ? (
		text
	) : (
		<>
			{text.slice(0, at)}
			<mark>{text.slice(at, at + query.length)}</mark>
			{text.slice(at + query.length)}
		</>
	);
}
function pendingLabel(id: string, requests?: StandingRequestView[]) {
	if (!requests?.length || requests[0]?.taskId !== id)
		return t("Standing request pending");
	return requests.some((row) => row.review)
		? t("Standing request pending · Your decision")
		: t("Standing request pending · Awaiting review");
}
export function rowLabel(
	row: WorkRow,
	query: string,
	phone: boolean,
	zone: string,
	requests?: StandingRequestView[],
) {
	if (row.kind === "task") {
		const { task, title, state, current } = row.view;
		if (row.standing && task.status === "open") {
			const { nextRun, standingSummary: summary } = row.standing;
			const next =
				nextRun === null
					? t("No next run")
					: nextRun && Number.isFinite(Date.parse(nextRun))
						? t("next {when}", {
								when: when(nextRun, summary?.timeZone ?? zone),
							})
						: t("Standing task");
			return {
				title,
				agent: task.assignee,
				state: summary
					? [
							plural(
								summary.scheduleCount,
								"{count} schedule",
								"{count} schedules",
							),
							next,
							t("To-dos: {count}", { count: summary.outstandingCount }),
						].join(" · ")
					: next,
				note: task.assignee?.name || "",
				date: task.updated,
				tone: "regular",
			};
		}
		const preview =
			current[0]?.preview || task.progress || task.description || task.handoff;
		const hit =
			query &&
			[preview, task.description, task.handoff, task.progress].find((text) =>
				text?.toLowerCase().includes(query.toLowerCase()),
			);
		return {
			title,
			agent: task.assignee,
			state: task.check?.fresh
				? taskWords({ state, check: task.check })
				: task.standingPending
					? pendingLabel(task.id, requests)
					: stateLabel(state),
			note:
				listPreview(hit || (phone && preview) || "") ||
				task.assignee?.name ||
				"",
			date: task.updated,
			tone: task.standingPending || task.check?.fresh ? "waiting" : state,
		};
	}
	const { entry } = row;
	const title = entry.displayName || entry.name;
	const agent = { name: entry.name };
	if (row.kind === "receiver")
		return {
			title,
			agent,
			state: t("Scheduled work"),
			note: scheduleSummary(row.entry.schedules, zone),
			tone: "regular",
			date: "",
		};
	const live = row.kind === "room" ? row.entry : undefined;
	const schedules = live ? schedulesOf(live) : [];
	const state = !live
		? t("Archived")
		: live.dismissed
			? t("Dismissed")
			: live.kind === "thread"
				? t("Thread · read-only")
				: !live.current
					? t("Earlier conversation")
					: schedules.length
						? scheduleSummary(schedules, zone)
						: live.kind === "group"
							? t("Group")
							: live.helper
								? t("Temp knight")
								: t("Conversation");
	const date = stamp(row.at, zone);
	const note = [
		live?.folder?.name,
		live?.hidden && t("Hidden"),
		listPreview(row.entry.preview),
	]
		.filter(Boolean)
		.join(" · ");
	return { title, agent, state, note, date, tone: row.group };
}
