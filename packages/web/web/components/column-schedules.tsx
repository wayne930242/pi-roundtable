// The two schedule lists a row's menu opens: a room's schedules, and a standing task's timings. They
// are two things at the host, so each is read and changed by its own routes.

import { useState } from "react";
import type {
	ScheduleView,
	StandingView,
	TaskSummaryView,
} from "../../src/api-types.ts";
import { api } from "../lib/api.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import {
	changeTiming,
	type MenuHost,
	readStanding,
	reason,
} from "../lib/menu-acts.ts";
import { translate as t } from "../lib/messages.ts";
import { toast } from "../lib/toast.ts";
import { useFetched } from "../lib/use-fetched.ts";
import { describeRecurrence } from "../pages/schedules.tsx";
import { Confirm } from "./confirm.tsx";
import { Sheet } from "./sheet.tsx";
import { Empty, Failure, Loading } from "./states.tsx";
import { ScheduleList } from "./work-label.tsx";

export function RoomSchedules(props: {
	open: boolean;
	room: string;
	host: MenuHost;
	onClose(): void;
}) {
	const [revision, setRevision] = useState(0);
	const [cancelling, setCancelling] =
		useState<Pick<ScheduleView, "id" | "title">>();
	const { data, error } = useFetched(
		async () =>
			(await api.schedules()).schedules.filter(
				(one) => one.room === props.room,
			),
		`${props.room}:${revision}`,
	);
	const changed = () => {
		setRevision((n) => n + 1);
		props.host.refresh();
	};
	return (
		<>
			<Sheet open={props.open} title={t("Schedules")} onClose={props.onClose}>
				{error && <Failure message={error} />}
				{!data && !error && <Loading />}
				{data && !data.length && (
					<Empty>{t("No schedule is left here.")}</Empty>
				)}
				{!!data?.length && (
					<ScheduleList
						schedules={data}
						refresh={changed}
						cancel={setCancelling}
					/>
				)}
			</Sheet>
			<Confirm
				open={cancelling !== undefined}
				title={t("Cancel this schedule?")}
				confirmLabel={t("Cancel schedule")}
				tone="danger"
				onClose={() => setCancelling(undefined)}
				onConfirm={async () => {
					if (!cancelling) return;
					await api.cancelSchedule(cancelling.id);
					changed();
					toast(t("Schedule cancelled."));
				}}
			>
				<p>
					{t(
						"“{title}” will not run again. Runs that already happened stay in the conversation.",
						{ title: cancelling?.title ?? "" },
					)}
				</p>
			</Confirm>
		</>
	);
}

export function TaskTimings(props: {
	open: boolean;
	task: TaskSummaryView;
	host: MenuHost;
	onClose(): void;
}) {
	const { task, host } = props;
	const { timeZone } = useConfig();
	const [revision, setRevision] = useState(0);
	const [busy, setBusy] = useState(false);
	const [removing, setRemoving] = useState<number>();
	const { data, error } = useFetched<StandingView>(
		() => readStanding(host, task.id),
		`${task.id}:${revision}`,
	);
	async function change(slot: number, action: "pause" | "remove") {
		if (!data) return;
		setBusy(true);
		try {
			await changeTiming(host, task, data, slot, action);
		} catch (failure) {
			toast(reason(failure), "danger");
		}
		setBusy(false);
		setRevision((n) => n + 1);
		host.refresh();
	}
	return (
		<>
			<Sheet open={props.open} title={t("Schedules")} onClose={props.onClose}>
				{error && <Failure message={error} />}
				{!data && !error && <Loading />}
				{data && !data.schedules.length && (
					<Empty>{t("No schedule is left here.")}</Empty>
				)}
				<ul className="work-reports">
					{data?.schedules.map((one) => (
						<li key={one.slot}>
							<span>{describeRecurrence(one.recurrence)}</span>
							<time dateTime={one.nextRun ?? undefined}>
								{one.nextRun
									? t("next {when}", {
											when: when(one.nextRun, one.timeZone || timeZone),
										})
									: one.paused
										? t("Paused")
										: t("No next run")}
							</time>
							{!one.paused && one.nextRun && (
								<button
									type="button"
									className="secondary"
									disabled={busy}
									onClick={() => void change(one.slot, "pause")}
								>
									{t("Pause")}
								</button>
							)}
							<button
								type="button"
								className="secondary"
								disabled={busy}
								onClick={() => setRemoving(one.slot)}
							>
								{t("Remove")}
							</button>
						</li>
					))}
				</ul>
			</Sheet>
			<Confirm
				open={removing !== undefined}
				title={t("Remove this schedule?")}
				confirmLabel={t("Remove")}
				tone="danger"
				onClose={() => setRemoving(undefined)}
				onConfirm={async () => {
					if (removing !== undefined) await change(removing, "remove");
				}}
			>
				<p>{t("It will not run again, and it cannot be brought back.")}</p>
			</Confirm>
		</>
	);
}
