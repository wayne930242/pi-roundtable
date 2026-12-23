import { useState } from "react";
import type { ScheduleView } from "../../src/api-types.ts";
import { Confirm } from "../components/confirm.tsx";
import { Icon } from "../components/icons.tsx";
import { Badge, Empty, Failure, Loading } from "../components/states.tsx";
import { api, messageOf } from "../lib/api.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { translate as t, wording } from "../lib/messages.ts";
import {
	legacyNavigation,
	steadyWorkspace,
	taskWorkspace,
} from "../lib/primary-chat.ts";
import { hrefFor } from "../lib/router.ts";
import { scheduleStatus } from "../lib/schedule-status.ts";
import { toast } from "../lib/toast.ts";
import { useFetched } from "../lib/use-fetched.ts";

const WEEKDAYS: Record<string, string> = {
	mon: wording("Mon"),
	tue: wording("Tue"),
	wed: wording("Wed"),
	thu: wording("Thu"),
	fri: wording("Fri"),
	sat: wording("Sat"),
	sun: wording("Sun"),
};

/** The recurrence the core stores, in words. */
export function describeRecurrence(recurrence: unknown): string {
	if (typeof recurrence !== "object" || recurrence === null) return "";
	const r = recurrence as Record<string, unknown>;
	const time = typeof r.time === "string" ? r.time : "";
	switch (r.kind) {
		case "once":
			return t("Once on {date} at {time}", {
				date: String(r.date ?? ""),
				time,
			});
		case "every":
			return Number(r.everyDays) === 1
				? t("Every day at {time}", { time })
				: t("Every {count} days at {time}", {
						count: Number(r.everyDays),
						time,
					});
		case "monthly-last-weekday":
		case "weekly": {
			const monthly = r.kind === "monthly-last-weekday";
			const weekdays = monthly ? [r.weekday] : r.weekdays;
			const days = Array.isArray(weekdays)
				? weekdays
						.map((day) => t(WEEKDAYS[String(day)] ?? String(day)))
						.join(t(", "))
				: "";
			return monthly
				? t("Last {days} of every month at {time}", { days, time })
				: t("{days} at {time}", { days, time });
		}
		default:
			return "";
	}
}

export function ScheduleToggle({
	schedule,
	refresh,
}: {
	schedule: Pick<ScheduleView, "id" | "title" | "paused">;
	refresh: () => void;
}) {
	const config = useConfig();
	const [busy, setBusy] = useState(false);
	if (!taskWorkspace(config) || legacyNavigation(config)) return null;
	return (
		<button
			type="button"
			className="secondary"
			disabled={busy}
			aria-label={
				schedule.paused
					? t("Resume {title}", { title: schedule.title })
					: t("Pause {title}", { title: schedule.title })
			}
			onClick={async () => {
				setBusy(true);
				try {
					await api.setSchedulePaused(schedule.id, !schedule.paused);
					refresh();
				} catch (error) {
					toast(messageOf(error), "danger");
				} finally {
					setBusy(false);
				}
			}}
		>
			{schedule.paused ? t("Resume") : t("Pause")}
		</button>
	);
}

/** Where it runs: a knight's room, or a task's conversation with its title and knight. */
function Place({ schedule }: { schedule: ScheduleView }) {
	const { room, task, label } = schedule;
	const opens = taskWorkspace(useConfig());
	if (task === null) return t("Task unavailable.");
	if (!task) return room ? <a href={hrefFor("room", room)}>{label}</a> : label;
	const title = task.title || t("Untitled task");
	return (
		<>
			{opens ? (
				<a href={hrefFor("tasks", task.conversationId)}>{title}</a>
			) : (
				title
			)}
			{" · "}
			{task.knight}
		</>
	);
}

/** What is scheduled to run by itself, with a way to cancel each. */
export function SchedulesPage() {
	const config = useConfig();
	const { timeZone } = config;
	const steady = steadyWorkspace(config);
	const [revision, setRevision] = useState(0);
	const [cancelling, setCancelling] = useState<ScheduleView>();
	const { data, error } = useFetched(
		() => api.schedules(),
		`schedules:${revision}`,
	);
	return (
		<div className="page">
			<header className="page-head">
				<h1>{t("Schedules")}</h1>
			</header>
			{error ? <Failure message={error} /> : null}
			{!data && !error ? <Loading /> : null}
			{data && data.schedules.length === 0 ? (
				<Empty>
					{t(
						"Nothing is scheduled. Ask a knight to remind you or to run something later.",
					)}
				</Empty>
			) : null}
			<ul className="schedule-list">
				{data?.schedules.map((schedule) => (
					<li key={schedule.id} className="card schedule">
						<div className="schedule-main">
							<div className="card-head">
								<strong>{schedule.title}</strong>
								{schedule.lastStatus ? (
									<Badge>{scheduleStatus(schedule.lastStatus)}</Badge>
								) : null}
							</div>
							<p className="meta">
								{describeRecurrence(schedule.recurrence)} ·{" "}
								{steady && (
									<>
										<Place schedule={schedule} /> ·{" "}
									</>
								)}
								{schedule.nextRun && !schedule.paused
									? t("next {when}", { when: when(schedule.nextRun, timeZone) })
									: t("Paused")}
							</p>
							<p className="schedule-prompt">{schedule.prompt}</p>
							<p className="meta">
								{!steady && (
									<>
										<Place schedule={schedule} /> ·{" "}
									</>
								)}
								{t("set by {name}", { name: schedule.createdBy })}
							</p>
						</div>
						<ScheduleToggle
							schedule={schedule}
							refresh={() => setRevision((v) => v + 1)}
						/>
						<button
							type="button"
							className="icon-button danger-icon"
							aria-label={t("Cancel {title}", { title: schedule.title })}
							onClick={() => setCancelling(schedule)}
						>
							<Icon name="trash" />
						</button>
					</li>
				))}
			</ul>
			<Confirm
				open={cancelling !== undefined}
				title={t("Cancel this schedule?")}
				confirmLabel={t("Cancel schedule")}
				tone="danger"
				onClose={() => setCancelling(undefined)}
				onConfirm={async () => {
					if (!cancelling) return;
					await api.cancelSchedule(cancelling.id);
					setRevision((value) => value + 1);
					toast(t("Schedule cancelled."));
				}}
			>
				<p>
					{t(
						"“{title}” will not run again. Runs that already happened stay in the conversation.",
						{
							title: cancelling?.title ?? "",
						},
					)}
				</p>
			</Confirm>
		</div>
	);
}
