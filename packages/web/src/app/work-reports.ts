import type { WorkSchedule } from "../api-types.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import type { WorkRoom } from "./work-access.ts";

/** Share one projection for empty and nonempty destinations. The schedule service can
 * retain a removed group's channel; its creation Date has millisecond precision. */
export async function workReports(
	host: Pick<OwnerAppOptions, "schedules">,
	scope: ReadonlyMap<string, WorkRoom>,
	keys: ReadonlySet<string>,
) {
	const result = new Map<string, WorkSchedule[]>();
	if (!host.schedules || !keys.size) return result;
	for (const {
		id,
		title,
		nextRun,
		recurrence,
		channel,
		createdAt,
	} of await host.schedules.all()) {
		if (!keys.has(channel)) continue;
		const source = scope.get(channel);
		if (
			!source ||
			source.kind === "thread" ||
			createdAt.getTime() < Date.parse(source.born)
		)
			continue;
		const list = result.get(channel) ?? [];
		list.push({ id, title, nextRun: nextRun.toISOString(), recurrence });
		result.set(channel, list);
	}
	for (const list of result.values())
		list.sort((a, b) => a.nextRun.localeCompare(b.nextRun) || a.id - b.id);
	return result;
}
