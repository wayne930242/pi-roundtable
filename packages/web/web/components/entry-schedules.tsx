import { useEffect, useState } from "react";
import type { ScheduleView } from "../../src/api-types.ts";
import { api } from "../lib/api.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { useSheetAt } from "../lib/sheet-at.ts";
import { useFetched } from "../lib/use-fetched.ts";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";
import { ScheduleList, scheduleSummary } from "./work-label.tsx";

/** The way to a place's schedules that a menu shows in place of the button. */
export interface SchedulesEntry {
	summary: string;
	open(): void;
}

/** Use the same authorized destination as All schedules, never an agent label or a partial search page. */
export default function EntrySchedules({
	room,
	task,
	address,
	offer,
}: ({ room: string; task?: never } | { task: string; room?: never }) & {
	/** The page's address, for a page that stays drawn after it: the sheet is open there only. */
	address?: string;
	/** On a phone the page's menu has the way in, and this draws only the sheet. */
	offer?: (entry: SchedulesEntry | undefined) => void;
}) {
	const here = (one: ScheduleView) =>
		task === undefined ? one.room === room : one.task?.taskId === task;
	const { timeZone } = useConfig();
	const [open, setOpen] = useSheetAt(address);
	const [revision, setRevision] = useState(0);
	const { data, error } = useFetched(
		async () => (await api.schedules()).schedules.filter(here),
		`${task === undefined ? room : `task:${task}`}:${revision}`,
	);
	const summary =
		error || !data?.length ? undefined : scheduleSummary(data, timeZone);
	useEffect(() => {
		if (!offer || !summary) return;
		offer({ summary, open: () => setOpen(true) });
		return () => offer(undefined);
	}, [offer, summary, setOpen]);
	if (!data || !summary) return null;
	return (
		<>
			{!offer && (
				<button
					type="button"
					className="entry-schedules secondary"
					aria-haspopup="dialog"
					onClick={() => setOpen(true)}
				>
					<Icon name="schedules" size={16} />
					<span>{summary}</span>
				</button>
			)}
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
