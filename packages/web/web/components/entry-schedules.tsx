import { useState } from "react";
import type { ScheduleView } from "../../src/api-types.ts";
import { api } from "../lib/api.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { useFetched } from "../lib/use-fetched.ts";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";
import { ScheduleList, scheduleSummary } from "./work-label.tsx";

/** Use the same authorized destination as All schedules, never an agent label or a partial search page. */
export default function EntrySchedules({
	room,
	task,
}: { room: string; task?: never } | { task: string; room?: never }) {
	const here = (one: ScheduleView) =>
		task === undefined ? one.room === room : one.task?.taskId === task;
	const { timeZone } = useConfig();
	const [open, setOpen] = useState(false);
	const [revision, setRevision] = useState(0);
	const { data, error } = useFetched(
		async () => (await api.schedules()).schedules.filter(here),
		`${task === undefined ? room : `task:${task}`}:${revision}`,
	);
	if (error || !data?.length) return null;
	return (
		<>
			<button
				type="button"
				className="entry-schedules secondary"
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
			>
				<Icon name="schedules" size={16} />
				<span>{scheduleSummary(data, timeZone)}</span>
			</button>
			{open && (
				<Sheet open title={t("Schedules")} onClose={() => setOpen(false)}>
					<ScheduleList
						schedules={data}
						refresh={() => setRevision((v) => v + 1)}
					/>
				</Sheet>
			)}
		</>
	);
}
