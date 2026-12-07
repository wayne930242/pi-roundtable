import {
	type CollectAttachments,
	type ContextFileOptions,
	checkContextFileOptions,
	saveContextFiles,
} from "../attachments/context-files.ts";
import { attachmentsOf } from "../attachments/turn-attachments.ts";
import {
	appendChannelContext,
	type ChannelContext,
	type ChannelContextOptions,
	mergeContextImages,
} from "../contract/channel-context.ts";
import type { InboundMessage } from "../contract/channels.ts";
import type { SurfacePort } from "../contract/surface.ts";
import { MAX_TURN_IMAGES, type TurnAttachments } from "../domain/attachment.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { OwnerIdentity } from "../identity/owner-identity.ts";
import { PluginError } from "../kernel/errors.ts";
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

export type { CollectAttachments, ContextFileOptions };

/** How a turn reads the channel around its message. */
export interface TurnContextPolicy {
	read: TurnContextReader;
	/** Options for every read, such as `authors`; the host's settings fill the rest. */
	options?: ChannelContextOptions;
	/**
	 * How many of the context's images the turn carries, 0 to 4, after its own. Absent: the host's
	 * `attachments.images` of its channel context settings (4 unless the host says otherwise); 0
	 * fetches none.
	 */
	images?: number;
	/**
	 * Saves the context's files into the attachment store, for `read_attachment` and tools: at most
	 * `max` newest files that are not images, each at most `maxBytes`, and apart from them up to
	 * `images` newest images (default 0). The turn carries none of them as images. Absent: none.
	 */
	files?: ContextFileOptions;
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
	/**
	 * Replaces the core collector, such as the sandbox's `collectPiAttachments` for a store a guest
	 * can write; the context's files are saved through it too.
	 */
	collect?: CollectAttachments;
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

/** The options of every read: the policy's, with its `images` as `attachments.images` when it sets them. */
function readOptions(
	policy: TurnContextPolicy,
): ChannelContextOptions | undefined {
	const { images } = policy;
	if (images === undefined) return policy.options;
	if (!Number.isInteger(images) || images < 0 || images > MAX_TURN_IMAGES)
		throw new PluginError(
			`turn assembly: context images must be a whole number from 0 to ${MAX_TURN_IMAGES}, not ${images}`,
		);
	const options = policy.options ?? {};
	return { ...options, attachments: { ...options.attachments, images } };
}

/** The core collector: a surface that made a message's files reads them itself, and they are never fetched. */
function coreCollector(
	options: TurnAssemblyOptions,
	prepareImages: boolean,
): CollectAttachments {
	const { surfaces, logger, fetchImpl } = options;
	return (message, dir) => {
		const surface = surfaces?.of?.(message.channel);
		const reader = surface?.readAttachment?.bind(surface);
		return attachmentsOf(message, dir, logger, fetchImpl, {
			...options.download,
			...(prepareImages ? {} : { prepareImages: false }),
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
 * first. A context that cannot be read is logged and the turn runs without it. Options that could
 * never work throw here, when the assembly is built.
 */
export function turnAssembly(options: TurnAssemblyOptions): TurnAssembly {
	const { logger, context: policy } = options;
	const read = policy ? readOptions(policy) : undefined;
	const contextFiles = policy ? policy.files : undefined;
	if (contextFiles) checkContextFileOptions(contextFiles);
	const collect = options.collect ?? coreCollector(options, true);
	// The core collector saves context files without decoding their images, which the turn never shows.
	const collectFiles = options.collect ?? coreCollector(options, false);
	const own = (message: InboundMessage) =>
		collect(message, options.attachmentDir(message.channel));
	/** The turn's own attachments, then the context's saved files; the images stay the turn's own. */
	const withContextFiles = async (
		message: InboundMessage,
		saved: TurnAttachments,
		context: ChannelContext | undefined,
	): Promise<TurnAttachments> => {
		if (!contextFiles || !context) return saved;
		const files = await saveContextFiles(
			context,
			message.channel,
			options.attachmentDir(message.channel),
			collectFiles,
			contextFiles,
		);
		return {
			files: [...saved.files, ...files.files],
			images: saved.images,
			failures: [...saved.failures, ...files.failures],
		};
	};
	const around = async (
		message: InboundMessage,
	): Promise<ChannelContext | undefined> => {
		if (!policy) return undefined;
		try {
			return await policy.read(message, read);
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
			const stored = await withContextFiles(message, saved, context);
			// The turn's own images first; the block mentions the context's only if they fit.
			const { attachments, kept } = mergeContextImages(stored, context);
			return { text: appendChannelContext(text, context, kept), attachments };
		},
		async steer(message, call) {
			const attachments = await own(message);
			return { text: withReference(message, call.forwarder), attachments };
		},
	};
}
