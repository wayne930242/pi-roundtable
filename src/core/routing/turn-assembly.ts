import { attachmentsOf } from "../attachments/turn-attachments.ts";
import {
	appendChannelContext,
	type ChannelContext,
	type ChannelContextOptions,
	mergeContextImages,
} from "../contract/channel-context.ts";
import type { InboundMessage } from "../contract/channels.ts";
import type { SurfacePort } from "../contract/surface.ts";
import type { TurnAttachments } from "../domain/attachment.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { OwnerIdentity } from "../identity/owner-identity.ts";
import type { Logger } from "../kernel/log.ts";
import { withReference } from "./message-text.ts";

/** A turn's text and what it carries besides, built from every piece a chat turn has. */
export interface AssembledTurn {
	/**
	 * The message text, its reply quote and forward, then the channel context block (and the
	 * pictures note when context images are carried). No `## Attachments` block: the core runtime
	 * appends it; another runtime appends it with `withAttachmentsBlock`.
	 */
	readonly text: string;
	/** The message's own files, then saved context files; its own images, then the context's, at most 4. */
	readonly attachments: TurnAttachments;
}

/** Reads the channel context of a message, such as `CHANNEL_CONTEXT.read` or a surface's own reader. */
export type TurnContextReader = (
	message: InboundMessage,
	options?: ChannelContextOptions,
) => Promise<ChannelContext | undefined>;

/** Saves a message's files into `dir` and prepares its images. */
export type CollectAttachments = (
	message: InboundMessage,
	dir: string,
) => Promise<TurnAttachments>;

/** How a turn reads the channel around its message. */
export interface TurnContextPolicy {
	read: TurnContextReader;
	/** Options for every read, such as `authors`; the host's settings fill the rest. */
	options?: ChannelContextOptions;
}

export interface TurnAssemblyOptions {
	/** Where a channel's attachments are saved. */
	attachmentDir: (channel: ChannelKey) => string;
	logger: Logger;
	/** Reads a message's files through the surface that made them, with its byte cap. */
	surfaces?: Partial<Pick<SurfacePort, "of">>;
	/** The downloads' limits of the core collector: all of a message's files together, and one file without a byte. */
	download?: { deadlineMs?: number; idleMs?: number };
	/** Replaceable in tests. */
	fetchImpl?: typeof fetch;
	/** Required: how the turn reads its channel context, or `false` for none. */
	context: TurnContextPolicy | false;
}

/** Builds a chat turn's text and attachments: one entry, so no piece can be left out. */
export interface TurnAssembly {
	/**
	 * For a turn's `run`: reads the channel context once (it is remembered as handed over).
	 * `context: false` skips it for this call, such as a group's round.
	 */
	turn(
		message: InboundMessage,
		call: { forwarder: OwnerIdentity; context?: boolean },
	): Promise<AssembledTurn>;
	/**
	 * For a turn's `busy.steer`: the reference and own attachments only. It never reads the channel
	 * context, so a refused steer, which the router then runs as its own turn, leaves it for that turn.
	 */
	steer(
		message: InboundMessage,
		call: { forwarder: OwnerIdentity },
	): Promise<AssembledTurn>;
}

/** The core collector: a surface that made a message's files reads them itself, and they are never fetched. */
function coreCollector(options: TurnAssemblyOptions): CollectAttachments {
	const { surfaces, logger, fetchImpl } = options;
	return (message, dir) => {
		const surface = surfaces?.of?.(message.channel);
		const reader = surface?.readAttachment?.bind(surface);
		return attachmentsOf(message, dir, logger, fetchImpl, {
			...options.download,
			...(surface?.maxAttachmentBytes === undefined
				? {}
				: { maxBytes: surface.maxAttachmentBytes }),
			...(reader ? { read: (ref) => reader(message.channel, ref) } : {}),
		});
	};
}

/**
 * The one way a chat turn is built: the message text with its reply quote and forward, its own
 * files and images, and, for `turn`, the channel context's text and images, the turn's own images
 * first. A context that cannot be read is logged and the turn runs without it.
 */
export function turnAssembly(options: TurnAssemblyOptions): TurnAssembly {
	const { logger, context: policy } = options;
	const collect = coreCollector(options);
	const own = (message: InboundMessage) =>
		collect(message, options.attachmentDir(message.channel));
	const around = async (
		message: InboundMessage,
	): Promise<ChannelContext | undefined> => {
		if (!policy) return undefined;
		try {
			return await policy.read(message, policy.options);
		} catch (error) {
			logger.warn(
				{ channel: message.channel, err: error },
				"channel context not read; the turn runs without it",
			);
			return undefined;
		}
	};
	return {
		async turn(message, call) {
			const saved = await own(message);
			const text = withReference(message, call.forwarder);
			const context =
				call.context === false ? undefined : await around(message);
			// The turn's own images first; the block mentions the context's only if they fit.
			const { attachments, kept } = mergeContextImages(saved, context);
			return { text: appendChannelContext(text, context, kept), attachments };
		},
		async steer(message, call) {
			const attachments = await own(message);
			return { text: withReference(message, call.forwarder), attachments };
		},
	};
}
