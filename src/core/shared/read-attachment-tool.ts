import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { plainText } from "../attachments/attachment-name.ts";
import type { ChannelAttachmentReader } from "../contract/channel-attachment.ts";
import {
	READ_LIMIT,
	type ReadResult,
	readAttachment,
} from "./attachment-reader.ts";
import { readChannelAttachment } from "./channel-attachment-read.ts";
import { toolOutput } from "./tool-result.ts";

/**
 * What the model gets for a read file: an image as one image part after a line naming it,
 * prepared (scaled down) as a turn's images are; text one piece at a time, with where to go on.
 */
export async function readResultOutput(
	name: string,
	result: ReadResult,
	offset: number,
) {
	if (result.kind === "image")
		return toolOutput({
			text: `"${plainText(name)}" (${result.mimeType}, ${result.bytes.byteLength} bytes) is shown below.`,
			images: [{ mimeType: result.mimeType, data: result.bytes }],
		});
	const { text, total } = result;
	const end = offset + text.length;
	const more =
		end < total
			? `\n\n[${end} of ${total} characters shown; call again with offset ${end} for more]`
			: "";
	return {
		content: [{ type: "text" as const, text: `${text}${more}` }],
		details: { total, limit: READ_LIMIT },
	};
}

/**
 * Registers `read_attachment` over one conversation's attachment store, and, with `channel`, the
 * files of its own channel's messages by id.
 */
export function readAttachmentExtension(
	dir: string,
	channel?: ChannelAttachmentReader,
): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
			name: "read_attachment",
			label: "Read attachment",
			description:
				"Read a file attached in this channel: by its name under Attachments, or by the id and message of an <attachment> line in the channel messages. Images come back as images; text and PDF files as text, in pieces (pass offset to continue).",
			parameters: Type.Object({
				file: Type.Optional(
					Type.String({ description: "File name from the Attachments list." }),
				),
				id: Type.Optional(
					Type.String({
						description:
							'The id="…" of an <attachment> line in the channel messages.',
					}),
				),
				message: Type.Optional(
					Type.String({
						description: 'The message="…" of that <attachment> line.',
					}),
				),
				offset: Type.Optional(
					Type.Integer({
						minimum: 0,
						description: "Character offset to start from.",
					}),
				),
			}),
			execute: async (_toolCallId, params) => {
				const offset = params.offset ?? 0;
				if ((params.file === undefined) === (params.id === undefined))
					throw new Error(
						"give exactly one of file or id: a name under Attachments, or the id of an <attachment> line",
					);
				if (params.file !== undefined)
					return readResultOutput(
						params.file,
						await readAttachment(dir, params.file, offset),
						offset,
					);
				const { name, result } = await readChannelAttachment(
					dir,
					{
						id: params.id ?? "",
						...(params.message === undefined
							? {}
							: { message: params.message }),
						offset,
					},
					channel,
				);
				return readResultOutput(name, result, offset);
			},
		});
	};
}
