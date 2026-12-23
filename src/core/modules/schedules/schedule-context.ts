import type { ChannelKey } from "../../domain/conversation.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { PERSONAL_TARGET } from "../../shared/personal-target.ts";
import type { ScheduleToolName } from "../../shared/schedule-tools.ts";
import type { ScheduleToolContext } from "./schedule-tools.ts";
import type { OwnerSchedules } from "./schedules.ts";

/** One destination and visibility resolver for both held previews and installed tools. */
export async function scheduleContext(
	schedules: OwnerSchedules,
	tool: ScheduleToolName,
	channel: ChannelKey,
	author: Speaker,
	conversations?: () => readonly ChannelKey[],
	peer?: ChannelKey,
): Promise<ScheduleToolContext> {
	const {
		store,
		channelFor,
		prechecks,
		holds,
		visibility,
		principalOf,
		target: kept = PERSONAL_TARGET,
	} = schedules;
	const target = peer ?? (await channelFor(channel, author.principalId, tool));
	const own = peer ? undefined : conversations?.();
	return {
		store,
		channel: target,
		...(own ? { channels: [...new Set([target, ...own])] } : {}),
		target: kept,
		author: {
			principalId: author.principalId,
			id: author.id,
			name: author.name,
			tier: author.tier,
		},
		now: new Date(),
		...(prechecks ? { prechecks } : {}),
		...(holds ? { holds } : {}),
		...(visibility ? { visibility: await visibility() } : {}),
		...(principalOf ? { principalOf } : {}),
	};
}
