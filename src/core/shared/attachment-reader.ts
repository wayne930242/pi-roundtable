import { join } from "node:path";
import {
	wasExpired,
	wasModelImageHidden,
} from "../attachments/attachment-expiry.ts";
import { MAX_ATTACHMENT_BYTES } from "../attachments/attachment-fetcher.ts";
import { isAttachmentName, plainText } from "../attachments/attachment-name.ts";
import { sniffImageType } from "../attachments/image-prep.ts";
import { AttachmentExpiredError } from "../attachments/tool-attachment.ts";
import {
	ATTACHMENT_TEXT_LIMIT,
	AttachmentTextError,
	readAttachmentText,
} from "./attachment-text.ts";

/** Characters returned per read; the model can ask for a later offset. */
export const READ_LIMIT = ATTACHMENT_TEXT_LIMIT;

/** A file read as text: one piece of it. */
export interface TextRead {
	kind: "text";
	text: string;
	/** Characters in the whole extracted text. */
	total: number;
}

/** A file whose bytes are an image the model reads (PNG, JPEG, GIF or WebP), as stored. */
export interface ImageRead {
	kind: "image";
	/** The type its bytes show. */
	mimeType: string;
	bytes: Uint8Array;
}

export type ReadResult = TextRead | ImageRead;

/**
 * Reads a stored attachment: an image the model reads, judged by its bytes, as its bytes; plain
 * text files directly and PDFs through unpdf, as text. Other files are refused with a message
 * naming what can take them, and so is an upload kept from the model. `file` must be a name
 * inside `dir`; paths are rejected.
 */
export async function readAttachment(
	dir: string,
	file: string,
	offset = 0,
): Promise<ReadResult> {
	if (!isAttachmentName(file)) {
		throw new Error(`"${plainText(file)}" is not an attachment name`);
	}
	const handle = Bun.file(join(dir, file));
	if (!(await handle.exists())) {
		if (await wasExpired(dir, file))
			throw new AttachmentExpiredError(plainText(file));
		throw new Error(`no attachment named "${file}" in this channel`);
	}
	if (await wasModelImageHidden(dir, file))
		throw new AttachmentTextError(
			"unsupported",
			`"${plainText(file)}": This image is not shown to you; use a document tool that reads image files.`,
		);
	// A file a surface took past the default limit is for tools that take files, not for reading whole.
	if (handle.size > MAX_ATTACHMENT_BYTES)
		throw new Error(
			`"${plainText(file)}" is too large to read as text (${handle.size} bytes); it is kept as a file for tools that take files.`,
		);
	let bytes: Uint8Array;
	try {
		bytes = new Uint8Array(await handle.arrayBuffer());
	} catch {
		// A file system error names the path on the host; the model sees only the attachment's name.
		throw new Error(`"${plainText(file)}" could not be read`);
	}
	return readBytes(file, bytes, offset);
}

/** The bytes of a file named `name`: an image the model reads as it is, anything else as text. */
export async function readBytes(
	name: string,
	bytes: Uint8Array,
	offset = 0,
	contentType?: string,
): Promise<ReadResult> {
	const mimeType = sniffImageType(bytes);
	if (mimeType) return { kind: "image", mimeType, bytes };
	const { text, total } = await readAttachmentText({
		name,
		...(contentType ? { contentType } : {}),
		bytes,
		offset: Math.max(0, Math.floor(offset)),
		limit: READ_LIMIT,
	});
	return { kind: "text", text, total };
}
