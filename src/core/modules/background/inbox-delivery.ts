import type { ScheduledOutcome } from "../../contract/channels.ts";
import type { SurfacePort } from "../../contract/surface.ts";
import type { ChannelKey } from "../../domain/sessions.ts";
import type { Logger } from "../../kernel/log.ts";
import type { BackgroundTurns } from "../../plugin-api/services.ts";
import { splitReply } from "../../presentation/reply-splitter.ts";

/** An already resolved destination. Only a logged error proceeds when the visible post fails. */
export interface RoomDelivery {
	post(channel: ChannelKey, text: string): Promise<void>;
	turn(channel: ChannelKey, text: string): Promise<ScheduledOutcome>;
	logger: Logger;
}

export function roomPost(
	surfaces: Pick<SurfacePort, "sendReply">,
): RoomDelivery["post"] {
	return (channel, text) =>
		surfaces.sendReply(channel, { chunks: splitReply(text) });
}

/** The process's own errors keep the configured conversation or primary place, never the app preference. */
export function errorInbox(
	surfaces: Pick<SurfacePort, "sendReply">,
	background: Pick<BackgroundTurns, "runErrorReport">,
	logger: Logger,
): RoomDelivery {
	return {
		post: roomPost(surfaces),
		turn: (channel, text) => background.runErrorReport(channel, text),
		logger,
	};
}

/** The sender may hold this very queue. Return the outcome inside a receipt, not as the receipt. */
export async function deliverToRoom(
	delivery: RoomDelivery,
	channel: ChannelKey,
	message:
		| { kind: "error"; text: string }
		| { kind: "inbox"; text: string; visible?: string },
): Promise<{ outcome: Promise<ScheduledOutcome> }> {
	const { logger } = delivery;
	const visible = message.kind === "error" ? message.text : message.visible;
	if (visible !== undefined) {
		try {
			await delivery.post(channel, visible);
		} catch (error) {
			if (message.kind !== "error") {
				logger.warn({ channel, err: error }, "inbox message not posted");
				throw error;
			}
			logger.error({ channel, err: error }, "error report not posted");
		}
	}
	const label = message.kind === "error" ? "error report" : "inbox delivery";
	const run = async (): Promise<ScheduledOutcome> => {
		try {
			const outcome = await delivery.turn(channel, message.text);
			if (outcome.status !== "ran")
				logger.warn({ channel, outcome }, `${label} not answered`);
			return outcome;
		} catch (error) {
			if (message.kind === "error")
				logger.error({ channel, err: error }, "error report turn failed");
			else logger.warn({ channel, err: error }, "inbox turn failed");
			return { status: "failed", error: String(error) };
		}
	};
	return { outcome: run() };
}
