import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
	ChannelContext,
	ChannelContextAttachment,
} from "../contract/channel-context.ts";
import type { InboundMessage } from "../contract/channels.ts";
import {
	type AttachmentFailure,
	MAX_TURN_IMAGES,
	type StoredAttachment,
	type TurnAttachments,
} from "../domain/attachment.ts";
import { PluginError } from "../kernel/errors.ts";

/** Saves a message's files into `dir` and prepares its images. */
export type CollectAttachments = (
	message: InboundMessage,
	dir: string,
) => Promise<TurnAttachments>;

/** Which files of the channel context a turn saves into its attachment store. */
export interface ContextFileOptions {
	/** How many non-image files are saved, the newest first. */
	max: number;
	/** The most bytes of one saved file. */
	maxBytes: number;
	/** How many images are saved, the newest first, apart from `max`; default 0, at most 4. */
	images?: number;
}

const IMAGE_NAME = /\.(png|jpe?g|gif|webp)$/i;

function isImage(file: ChannelContextAttachment): boolean {
	return file.contentType.startsWith("image/") || IMAGE_NAME.test(file.name);
}

/** Refuses options that could never save what they say, when the turn assembly is built. */
export function checkContextFileOptions(options: ContextFileOptions): void {
	const { max, maxBytes, images } = options;
	if (!Number.isSafeInteger(max) || max < 0)
		throw new PluginError(
			`context files: max must be a whole number of files, 0 or more, not ${max}`,
		);
	if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
		throw new PluginError(
			`context files: maxBytes must be a positive whole number of bytes, not ${maxBytes}`,
		);
	if (
		images !== undefined &&
		(!Number.isInteger(images) || images < 0 || images > MAX_TURN_IMAGES)
	)
		throw new PluginError(
			`context files: images must be a whole number from 0 to ${MAX_TURN_IMAGES}, not ${images}`,
		);
}

/** The prefix of a context file saved under `id`, a surface's id of it, which no other file shares. */
function prefixFor(id: string): string {
	return `ctx-${id}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 160);
}

/** Where a context file is saved: by the surface's id of it, else its message and place there. */
function prefixOf(file: ChannelContextAttachment, index: number): string {
	return prefixFor(file.id ?? `${file.messageId}-${index}`);
}

/** How the store's name of the context file with this id starts, as `read_attachment` finds it. */
export function contextFileStart(id: string): string {
	return `${prefixFor(id)}-0-`;
}

/**
 * A file this prefix already saved, as a regular file, when an earlier turn handed the same
 * message: the store refuses to overwrite one, so it is listed again instead of fetched again.
 * A store replaced with a file or a symlink (a guest with a shell can) is never listed through;
 * the collector that follows repairs it, as a normal turn's does.
 */
function saved(
	dir: string,
	prefix: string,
	file: ChannelContextAttachment,
): StoredAttachment | undefined {
	if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
		return undefined;
	const stored = readdirSync(dir).find((entry) =>
		entry.startsWith(`${prefix}-0-`),
	);
	if (!stored) return undefined;
	const path = join(dir, stored);
	const stat = lstatSync(path);
	if (!stat.isFile()) return undefined;
	return {
		name: file.name,
		file: stored,
		path,
		contentType: file.contentType || "application/octet-stream",
		size: stat.size,
		fromReference: false,
		fromContext: true,
	};
}

/** One context file as the message a collector saves, under the file's own prefix. */
function contextFileMessage(
	channel: InboundMessage["channel"],
	prefix: string,
	file: ChannelContextAttachment,
): InboundMessage {
	return {
		channel,
		messageId: prefix,
		authorId: "",
		authorName: "",
		authorIsBot: false,
		isDirect: false,
		mentionsBot: false,
		repliesToBot: false,
		text: "",
		attachments: [
			{
				url: file.url,
				name: file.name,
				size: file.size,
				...(file.contentType ? { contentType: file.contentType } : {}),
				...(file.id ? { id: file.id } : {}),
				messageId: file.messageId,
			},
		],
	};
}

/** A byte limit as people read it: whole MiB as such, anything else in bytes. */
function limitText(bytes: number): string {
	const mib = 1024 * 1024;
	return bytes % mib === 0 ? `${bytes / mib} MiB` : `${bytes} bytes`;
}

/**
 * Saves the files people posted in the channel context into the turn's attachment store, so
 * `read_attachment` and tools open them: the newest first, at most `max` files that are not
 * images and, apart from them, at most `images` images, each at most `maxBytes`. Each file is
 * named `ctx-<its id>-0-<name>` and marked `fromContext`; the turn carries none of its images.
 */
export async function saveContextFiles(
	context: ChannelContext | undefined,
	channel: InboundMessage["channel"],
	dir: string,
	collect: CollectAttachments,
	options: ContextFileOptions,
): Promise<TurnAttachments> {
	const files: StoredAttachment[] = [];
	const failures: AttachmentFailure[] = [];
	const limit = { documents: options.max, images: options.images ?? 0 };
	const count = { documents: 0, images: 0 };
	const candidates = (context?.messages ?? [])
		.toReversed()
		.flatMap((message) =>
			(message.attachments ?? []).map((file, index) => ({ file, index })),
		);
	for (const { file, index } of candidates) {
		// Only a saved file takes a place, so one too large or not received leaves it to the next.
		const kind = isImage(file) ? "images" : "documents";
		if (count[kind] >= limit[kind]) continue;
		if (file.size > options.maxBytes) {
			failures.push({
				name: file.name,
				reason: `larger than ${limitText(options.maxBytes)} (${file.size} bytes); not saved from the channel messages`,
				fromReference: false,
			});
			continue;
		}
		const prefix = prefixOf(file, index);
		const already = saved(dir, prefix, file);
		if (already) {
			files.push(already);
			count[kind] += 1;
			continue;
		}
		const got = await collect(contextFileMessage(channel, prefix, file), dir);
		files.push(...got.files.map((f) => ({ ...f, fromContext: true })));
		failures.push(...got.failures);
		count[kind] += got.files.length;
	}
	return { files, failures, images: [] };
}
