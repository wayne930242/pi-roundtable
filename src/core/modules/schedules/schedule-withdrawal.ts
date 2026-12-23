import type { ScheduleStore } from "../../plugin-api/services.ts";
import { watchWithdrawal } from "../../routing/withdrawal.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import type { Schedule } from "./schedule-store.ts";

/**
 * Lets a claimed run of a recurring schedule be cancelled, paused or changed away while it waits.
 * Its claim consumed a one-time schedule, so there is nothing left to take back. A store without
 * `get` cannot be asked, and one that keeps no revisions cannot tell a change.
 */
export function watchSchedule(
	schedule: Schedule,
	next: Date | undefined,
	store: Partial<Pick<ScheduleStore, "get">>,
): void {
	if (!next) return;
	watchWithdrawal(schedule, async () => {
		// Looked up only when a run asks, since a stand-in store may refuse a method it has not got.
		if (!store.get) return undefined;
		const live = await store.get(schedule.id);
		const revision = revisionOf(schedule);
		const now = live && revisionOf(live);
		const how = !live
			? "cancelled"
			: live.paused
				? "paused"
				: revision && now && revision !== now
					? "changed"
					: undefined;
		return how && `it was ${how} while this run waited`;
	});
}
