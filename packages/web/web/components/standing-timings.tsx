import type { StandingRecurrence, Weekday } from "pi-roundtable";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { Checkbox, DateField, Select, TextField } from "./fields.tsx";
import { Icon } from "./icons.tsx";

export interface Timing {
	id: string;
	kind: StandingRecurrence["kind"] | "";
	time: string;
	date: string;
	instant?: string;
	interval: string;
	weekdays: Weekday[];
	weekday: Weekday | "";
}
export function blankTiming(): Timing {
	return {
		id: crypto.randomUUID(),
		kind: "",
		time: "",
		date: "",
		interval: "1",
		weekdays: [],
		weekday: "",
	};
}
/** Keep slot order and a distinct form identity even for two identical schedules. */
export function draftTiming(schedule: StandingRecurrence): Timing {
	const field = { ...blankTiming(), kind: schedule.kind, time: schedule.time };
	switch (schedule.kind) {
		case "monthly-last-weekday":
			return { ...field, weekday: schedule.weekday };
		case "once":
			return { ...field, date: schedule.date, instant: schedule.instant };
		case "weekly":
			return { ...field, weekdays: [...schedule.weekdays] };
		case "every":
			return {
				...field,
				date: schedule.startDate,
				interval: String(schedule.everyDays),
			};
	}
}
function recurrence({
	kind,
	time,
	date,
	instant,
	interval,
	weekdays,
	weekday,
}: Timing): StandingRecurrence | undefined {
	if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return;
	switch (kind) {
		case "monthly-last-weekday":
			return weekday ? { kind, time, weekday } : undefined;
		case "once":
			return date
				? { kind, time, date, ...(instant && { instant }) }
				: undefined;
		case "weekly":
			return weekdays.length ? { kind, time, weekdays } : undefined;
		case "every":
			return date && /^[1-9]\d{0,2}$/.test(interval) && Number(interval) <= 365
				? { kind, time, startDate: date, everyDays: Number(interval) }
				: undefined;
		default:
			return;
	}
}
export function timings(fields: Timing[]) {
	const schedules: StandingRecurrence[] = [];
	for (const field of fields) {
		const value = recurrence(field);
		if (!value) return;
		schedules.push(value);
	}
	return schedules.length ? schedules : undefined;
}
const days: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
function weekday(day: Weekday) {
	return {
		mon: t("Mon"),
		tue: t("Tue"),
		wed: t("Wed"),
		thu: t("Thu"),
		fri: t("Fri"),
		sat: t("Sat"),
		sun: t("Sun"),
	}[day];
}
export function StandingTimings({
	fields,
	change,
}: {
	fields: Timing[];
	change: (value: Timing[]) => void;
}) {
	const { timeZone } = useConfig();
	return (
		<div className="standing-timings">
			<strong>
				<Icon name="schedules" size={16} /> {t("Schedules")} · {timeZone}
			</strong>
			{fields.map((field, i) => {
				// A DST fold instant describes the original local minute only.
				const update = (patch: Partial<Timing>) =>
					change(
						fields.map((item) =>
							item === field ? { ...item, instant: undefined, ...patch } : item,
						),
					);
				return (
					<fieldset
						key={field.id}
						className="standing-timing"
						aria-label={t("Schedule {number}", { number: i + 1 })}
					>
						<Select
							name="standing-kind"
							aria-label={t("Frequency")}
							value={field.kind}
							onChange={(e) =>
								update({ kind: e.currentTarget.value as Timing["kind"] })
							}
						>
							<option value="">{t("Choose frequency")}</option>
							<option value="once">{t("Once")}</option>
							<option value="weekly">{t("Weekly")}</option>
							<option value="every">{t("Every few days")}</option>
							<option value="monthly-last-weekday">
								{t("Last weekday of each month")}
							</option>
						</Select>
						<TextField
							name="standing-time"
							aria-label={t("Time (HH:mm)")}
							placeholder="HH:mm"
							value={field.time}
							onChange={(e) => update({ time: e.currentTarget.value })}
						/>
						{field.kind === "monthly-last-weekday" && (
							<Select
								name="standing-weekday"
								aria-label={t("Day of the week")}
								value={field.weekday}
								onChange={(e) =>
									update({
										weekday: e.currentTarget.value as Timing["weekday"],
									})
								}
							>
								<option value="">{t("Choose a weekday")}</option>
								{days.map((day) => (
									<option key={day} value={day}>
										{t("Last {day} of each month", { day: weekday(day) })}
									</option>
								))}
							</Select>
						)}
						{field.kind === "weekly" && (
							<div className="standing-days">
								{days.map((day) => (
									<label key={day}>
										<Checkbox
											checked={field.weekdays.includes(day)}
											onChange={(e) =>
												update({
													weekdays: e.currentTarget.checked
														? [...field.weekdays, day]
														: field.weekdays.filter((d) => d !== day),
												})
											}
										/>
										{weekday(day)}
									</label>
								))}
							</div>
						)}
						{(field.kind === "once" || field.kind === "every") && (
							<label>
								{field.kind === "once" ? t("Date") : t("Start date")}
								<DateField
									name="standing-date"
									value={field.date}
									onChange={(e) => update({ date: e.currentTarget.value })}
								/>
							</label>
						)}
						{field.kind === "every" && (
							<label>
								{t("Interval (1–365 days)")}
								<TextField
									inputMode="numeric"
									name="standing-interval"
									value={field.interval}
									onChange={(e) => update({ interval: e.currentTarget.value })}
								/>
							</label>
						)}
						{fields.length > 1 && (
							<button
								type="button"
								className="link-button"
								aria-label={t("Remove schedule {number}", { number: i + 1 })}
								onClick={() => change(fields.filter((item) => item !== field))}
							>
								{t("Remove")}
							</button>
						)}
					</fieldset>
				);
			})}
			<button
				type="button"
				className="link-button"
				onClick={() => change([...fields, blankTiming()])}
			>
				<Icon name="plus" size={16} />
				{t("Add schedule")}
			</button>
		</div>
	);
}
