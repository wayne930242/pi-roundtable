import type { ScheduleStore } from "pi-roundtable";
import type { WorkSchedule } from "../api-types.ts";
import type { WorkRoom } from "./work-access.ts";

/** A removed group's schedules can outlive its channel. Only older stores
 * need the millisecond comparison, both before and after the first report. */
export async function workReports(
	host: { schedules?: Pick<ScheduleStore, "all" | "summaries"> },
	scope: ReadonlyMap<string, WorkRoom>,
	keys: ReadonlySet<string>,
) {
	const result = new Map<string, WorkSchedule[]>();
	if (!host.schedules || !keys.size) return result;
	const schedules = await (host.schedules.summaries?.() ??
		host.schedules.all());
	for (const {
		id,
		title,
		nextRun,
		paused,
		recurrence,
		channel,
		createdAt,
	} of schedules) {
		if (!keys.has(channel)) continue;
		const source = scope.get(channel);
		if (!source || source.kind === "thread") continue;
		const earlier =
			typeof createdAt === "string"
				? Temporal.Instant.compare(createdAt, source.born) < 0
				: createdAt.getTime() < Date.parse(source.born);
		if (earlier) continue;
		const list = result.get(channel) ?? [];
		list.push({
			id,
			title,
			nextRun: paused ? null : nextRun.toISOString(),
			...(paused && { paused: true }),
			recurrence,
		});
		result.set(channel, list);
	}
	for (const list of result.values())
		list.sort(
			(a, b) =>
				Number(!!a.paused) - Number(!!b.paused) ||
				(a.nextRun ?? "").localeCompare(b.nextRun ?? "") ||
				a.id - b.id,
		);
	return result;
}
