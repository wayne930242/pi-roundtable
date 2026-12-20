import { type ChannelKey, channelKey, isHelper, roomOf } from "pi-roundtable";
import { mountNotices } from "../notices/mount.ts";
import { PersonCharacters } from "../profile/characters.ts";
import { EndpointPolicy } from "../push/endpoint.ts";
import { PushMutes, roomMuted } from "../push/mutes.ts";
import { QuietClock } from "../push/quiet-hours.ts";
import { PushSender } from "../push/sender.ts";
import { PushSubscriptions } from "../push/subscriptions.ts";
import { PushService } from "../push/triggers.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import type { Sockets } from "./sockets.ts";
import type { WebThreads } from "./threads.ts";

export function appPush(
	options: OwnerAppOptions,
	sockets: Sockets,
	threads: WebThreads,
) {
	const { agents, identity, logger } = options;
	const subscriptions = new PushSubscriptions(options.database);
	const mutes = new PushMutes(options.database);
	const policy = new EndpointPolicy(options.push.endpointHosts);
	const quietClock = options.push.quietHours
		? new QuietClock(options.push.quietHours, options.push.timeZone)
		: undefined;
	const quiet = quietClock ? (at: number) => quietClock.quietAt(at) : undefined;
	const held = roomMuted(
		mutes,
		threads,
		channelKey(options.surface, "thread."),
	);
	const characters = new PersonCharacters(options.database);
	const mounted = mountNotices({
		database: options.database,
		logger,
		registry: options.registry,
		gate: options.gate,
		sockets,
		identity,
		...(options.extras.profiles ? { profiles: options.extras.profiles } : {}),
		characters,
		subscriptions,
		policy,
		mount: options.mount,
		routing: options.extras.routing,
		push: options.extras.push,
		...(quiet ? { quiet } : {}),
		...(options.push.vapid ? { vapid: options.push.vapid } : {}),
		onboarding: options.extras.onboarding,
	});
	const push = new PushService({
		hostRoom: (room) => options.registry.isHostRoom(room),
		subscriptions,
		// The app signs only with its own key; with an external sender it queues for it instead.
		...(options.push.vapid
			? {
					sender: new PushSender({
						vapid: options.push.vapid,
						subject: options.push.subject,
						policy,
						...(options.push.fetch ? { fetch: options.push.fetch } : {}),
						logger,
					}),
				}
			: {}),
		...(mounted.route ? { route: mounted.route } : {}),
		identity,
		visible: (principalId) => sockets.anyVisible(principalId),
		preview: options.push.preview,
		...(quiet ? { quiet } : {}),
		muted: async (room) => {
			const named = roomOf(room as ChannelKey, [options.surface]);
			// A temp knight's answers reach its knight's room, which pushes; its own room stays quiet.
			if (
				named?.kind === "agent" &&
				isHelper(agents.directory.agent(named.name))
			)
				return true;
			return held(room);
		},
		urlOf: options.push.urlOf,
		logger,
	});
	return { mutes, characters, mounted, push, subscriptions };
}
