import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { plainText } from "../attachments/attachment-name.ts";
import {
	READ_LIMIT,
	type ReadResult,
	readAttachment,
} from "./attachment-reader.ts";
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

/** Registers `read_attachment` over one channel's attachment store. */
export function readAttachmentExtension(dir: string): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
			name: "read_attachment",
			label: "Read attachment",
			description:
				"Read a file attached in this channel, by the file name listed under Attachments. Images come back as images; text and PDF files as text, in pieces (pass offset to continue).",
			parameters: Type.Object({
				file: Type.String({
					description: "File name from the Attachments list.",
				}),
				offset: Type.Optional(
					Type.Integer({
						minimum: 0,
						description: "Character offset to start from.",
					}),
				),
			}),
			execute: async (_toolCallId, params) => {
				const offset = params.offset ?? 0;
				return readResultOutput(
					params.file,
					await readAttachment(dir, params.file, offset),
					offset,
				);
			},
		});
	};
}
