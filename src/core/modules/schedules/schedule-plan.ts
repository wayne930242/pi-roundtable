import { createHash } from "node:crypto";
import { ScheduleError } from "../../domain/errors.ts";
import { timeZone } from "../../kernel/time.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import type { SchedulePlan, ScheduleToolContext } from "./schedule-tools.ts";

export function digest(value: object) {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Relative times run from the save, not the request. Seal the offset and rounding rule;
 * for absolute timing bind the effective first instant, not merely its wall-clock labels. */
export async function planKey(
	ctx: ScheduleToolContext,
	plan: SchedulePlan,
	input: Record<string, unknown>,
) {
	const { schedule } = plan;
	const relative =
		input.in_minutes === undefined
			? {}
			: {
					recurrence: { minutesAfterSave: input.in_minutes, round: "up" },
					nextRun: undefined,
				};
	const common = {
		author: ctx.author,
		channel: ctx.channel,
		visibility: ctx.visibility,
		channels: ctx.channels,
		target: ctx.target.name,
		limits: ctx.target.schedules,
		zone: timeZone(),
	};
	if (plan.kind === "create")
		return digest({
			...common,
			kind: plan.kind,
			schedule: { ...schedule, ...relative },
			creators: plan.creators?.toSorted(),
		});
	const baseline = revisionOf(plan.schedule);
	if (!baseline) throw new ScheduleError("missing schedule definition");
	const { lastRun, lastStatus, ...definition } = plan.schedule;
	const creator =
		(await ctx.principalOf?.(schedule.createdById)) ?? schedule.createdById;
	return digest({
		...common,
		kind: plan.kind,
		baseline,
		definition,
		creator,
		change: { ...plan.change, ...relative },
	});
}
