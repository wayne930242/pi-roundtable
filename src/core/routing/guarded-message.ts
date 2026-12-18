import type {
	ChannelClaim,
	ConversationPort,
	InboundMessage,
} from "../contract/channels.ts";
import { snapshotSpeaker } from "../identity/contact.ts";
import { PluginError } from "../kernel/errors.ts";
import { recoverFresh } from "./channel-restart.ts";
import type { ChannelRouterOptions } from "./channel-router.ts";
import type { RunningTurns } from "./turn-records.ts";

export interface GuardedDelivery {
	check(): Promise<void>;
	accept(): Promise<void>;
}

interface Options
	extends Pick<
		ChannelRouterOptions,
		"queue" | "observers" | "principals" | "logger" | "surfaces"
	> {
	owner(): ChannelClaim | undefined;
	turns: RunningTurns;
}

/** A guard belongs to this invocation, never to an observer's message or the editable queue.
 * Start-over uses this same queue. Neither steer nor deliver before earlier work finishes. */
export function guardedMessage(
	given: InboundMessage,
	delivery: Parameters<NonNullable<ConversationPort["handleGuarded"]>>[1],
	options: Options,
): Promise<boolean> {
	const { peerBot: _peer, speaker: _speaker, ...message } = given;
	const { channel } = message;
	const { queue, turns, observers, logger } = options;
	const receipt = Promise.withResolvers<boolean>();
	// Invoke synchronously before the claim starts the turn. A notification failure
	// must never turn an accepted message into a refusal or hold up the reply.
	const notifyAccepted = async () => {
		try {
			await delivery.onAccepted?.();
		} catch {
			logger.warn({ channel }, "guarded acceptance notification failed");
		}
	};
	let accepting = false;
	let accepted = false;
	const run = queue.run(channel, async () => {
		if (
			!message.actor ||
			message.integration ||
			message.authorIsBot ||
			!message.text.trim()
		)
			return;
		await delivery.check();
		const claim = options.owner();
		if (!claim?.admitGuarded) return;
		const checkClaim = () => {
			if (queue.closed || options.owner() !== claim)
				throw new PluginError("The channel changed.");
		};
		const check = async () => {
			await delivery.check();
			checkClaim();
		};
		const accept = async () => {
			if (accepting) throw new PluginError("The message was already taken.");
			accepting = true;
			checkClaim();
			const messageId = await delivery.accept();
			checkClaim();
			accepted = true;
			void notifyAccepted();
			observers?.notify({ ...message, messageId });
			receipt.resolve(true);
		};
		// Unlike a first contact, a resume must never create or claim a principal.
		const speaker = await options.principals?.peek?.(message.actor, {
			conversation: channel,
		});
		if (
			speaker?.tier !== "owner" ||
			speaker.principalId !== delivery.principalId
		)
			return;
		await check();
		await recoverFresh(options, channel, claim);
		const input = { ...message, speaker: snapshotSpeaker(speaker) };
		const admission = claim.admitGuarded(input, check, accept);
		if (!admission) return;
		if (admission.kind !== "turn") {
			admission.unanswered({
				status: "skipped",
				reason: "Expected a guarded turn.",
			});
			return;
		}
		await turns.run(input, () => admission.run());
	});
	void run.then(
		() => receipt.resolve(false),
		(error: unknown) => {
			if (accepted)
				logger.error({ channel, err: error }, "guarded turn failed");
			receipt.resolve(false);
		},
	);
	return receipt.promise;
}
