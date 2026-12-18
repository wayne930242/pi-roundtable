import type { ChannelClaim } from "../contract/channels.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import type { ChannelRouterOptions } from "./channel-router.ts";

type RestartOptions = Pick<
	ChannelRouterOptions,
	"surfaces" | "queue" | "logger"
>;

/** Inside the queue, before the first use after an interrupted reset. */
export function recoverFresh(
	options: RestartOptions,
	channel: ChannelKey,
	claim: ChannelClaim,
) {
	return options.surfaces
		?.of(channel)
		?.recoverFresh?.(channel, () => claim.startFresh(channel));
}

export function restartChannel(
	options: RestartOptions,
	channel: ChannelKey,
	owner: () => ChannelClaim | undefined,
	admitting: () => Promise<unknown> | undefined,
) {
	const surface = options.surfaces?.of(channel);
	const enqueue = () =>
		options.queue.run(channel, async () => {
			const claim = owner();
			if (!claim) throw new Error(`no conversation owns ${channel}`);
			const mark = await surface?.prepareFresh?.(channel, "restart");
			const kind = await claim.startFresh(channel);
			if (mark) await mark();
			else {
				try {
					await surface?.markFresh?.(channel);
				} catch (error) {
					options.logger.warn(
						`could not mark the restart of ${channel}: ${error instanceof Error ? error.message : String(error)}`,
					);
				}
			}
			return kind;
		});
	// An earlier Web send has published and delivered, but admission may still be
	// resolving the speaker. Wait for it to queue its turn, not for its reply.
	return surface?.orderFresh
		? surface.orderFresh(channel, async () => {
				await admitting();
				return enqueue();
			})
		: enqueue();
}
