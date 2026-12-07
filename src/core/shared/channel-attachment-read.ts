import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MAX_ATTACHMENT_BYTES } from "../attachments/attachment-fetcher.ts";
import { plainText } from "../attachments/attachment-name.ts";
import { contextFileStart } from "../attachments/context-files.ts";
import type {
	ChannelAttachmentErrorCode,
	ChannelAttachmentReader,
} from "../contract/channel-attachment.ts";
import {
	type ReadResult,
	readAttachment,
	readBytes,
} from "./attachment-reader.ts";

/** What the model reads for each way a read by id fails; never the file's address. */
const FAILURES: Readonly<Record<ChannelAttachmentErrorCode, string>> = {
	"not-found": "no such file in this channel",
	"too-large": "it is too large to read here",
	gone: "the channel no longer serves it; ask for it to be posted again",
	unavailable: "it cannot be read now; try again later",
	invalid: "it cannot be read with these limits",
};

const failureOf = (error: unknown): string => {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" && code in FAILURES
		? FAILURES[code as ChannelAttachmentErrorCode]
		: FAILURES.unavailable;
};

/** The store's file of a context attachment saved under `id`, as a regular file; undefined when none. */
function storedContextFile(dir: string, id: string): string | undefined {
	if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
		return undefined;
	const start = contextFileStart(id);
	return readdirSync(dir).find(
		(entry) =>
			entry.startsWith(start) &&
			lstatSync(join(dir, entry), { throwIfNoEntry: false })?.isFile() === true,
	);
}

/**
 * Reads an `<attachment id=…>` of the channel messages: from the store when a turn saved it
 * there (`ctx-<id>-0-…`), else through `reader`, which is bound to the conversation's own channel,
 * so the model never names one. Throws an error the model reads when it cannot.
 */
export async function readChannelAttachment(
	dir: string,
	request: { id: string; message?: string; offset: number },
	reader?: ChannelAttachmentReader,
): Promise<{ name: string; result: ReadResult }> {
	const stored = storedContextFile(dir, request.id);
	if (stored)
		return {
			name: stored,
			result: await readAttachment(dir, stored, request.offset),
		};
	const id = plainText(request.id);
	const reading =
		request.message === undefined
			? undefined
			: reader?.({
					messageId: request.message,
					attachmentId: request.id,
					maxBytes: MAX_ATTACHMENT_BYTES,
				});
	if (!reading) {
		if (reader && request.message === undefined)
			throw new Error(
				`pass message too: the message="…" of the <attachment id="${id}"> line`,
			);
		throw new Error(
			"this conversation cannot read channel files by id; ask for the file to be attached",
		);
	}
	let file: Awaited<typeof reading>;
	try {
		file = await reading;
	} catch (error) {
		throw new Error(`attachment "${id}": ${failureOf(error)}`);
	}
	return {
		name: file.name,
		result: await readBytes(
			file.name,
			file.bytes,
			request.offset,
			file.contentType,
		),
	};
}
