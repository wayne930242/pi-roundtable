// Reading a file posted in a conversation's own channel by its ids, whatever the surface: what
// `ChatSurface.readChannelAttachment` answers and `read_attachment` reads by id.

/** Which file of a channel to read: one attachment of one message there. */
export interface ChannelAttachmentRequest {
	/** The message that carries the file, as an `<attachment message="…">` line names it. */
	messageId: string;
	/** The surface's id of the file, as an `<attachment id="…">` line names it. */
	attachmentId: string;
	/** The most bytes read for this call; it may lower the surface's own cap, never raise it. */
	maxBytes?: number;
}

/** One file's bytes, read from its channel as it is now. */
export interface ChannelAttachmentBytes {
	/** The file's id, as asked for. */
	id: string;
	name: string;
	/** Empty when the surface does not say. */
	contentType: string;
	/** The number of bytes read, which is `bytes.byteLength`. */
	size: number;
	bytes: Uint8Array;
	/** The title the uploader gave it, when there is one. */
	title?: string;
	/** The description the uploader gave it, such as its alt text, when there is one. */
	description?: string;
}

/**
 * Why a file was not read, as the `code` of a reader's rejection: `not-found` (no such message
 * in the channel, or no such file on it), `too-large` (over the cap), `gone` (the surface no
 * longer serves the file), `unavailable` (the surface cannot be asked now; trying later may work),
 * `invalid` (a `maxBytes` that is not a positive whole number).
 */
export type ChannelAttachmentErrorCode =
	| "invalid"
	| "not-found"
	| "too-large"
	| "gone"
	| "unavailable";

/**
 * Reads a file of one conversation's own channel, the channel bound before the model asks;
 * `undefined` when nothing can read it there, such as a surface without
 * `readChannelAttachment` or no running turn.
 */
export type ChannelAttachmentReader = (
	request: ChannelAttachmentRequest,
) => Promise<ChannelAttachmentBytes> | undefined;
