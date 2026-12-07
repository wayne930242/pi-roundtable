import { expect, test } from "bun:test";
import type { StoredAttachment } from "../domain/attachment.ts";
import { withAttachmentsBlock } from "./prompt-block.ts";

const stored = (
	file: string,
	patch: Partial<StoredAttachment> = {},
): StoredAttachment => ({
	name: file,
	file,
	path: `/data/${file}`,
	contentType: "image/png",
	size: 2048,
	fromReference: false,
	...patch,
});

test("a file saved from the channel messages is named as such and as not shown, even beside images the turn shows", () => {
	const text = withAttachmentsBlock("hi", {
		files: [
			stored("m-0-own.png"),
			stored("ctx-a1-0-map.png", { name: "map.png", fromContext: true }),
		],
		images: [{ data: "x", mimeType: "image/png" }],
		failures: [],
	});
	expect(text).toBe(
		[
			"hi",
			"",
			"## Attachments",
			"Images among them are shown to you directly. Read other files with read_attachment.",
			'- m-0-own.png (original name "m-0-own.png", image/png, 2 KB)',
			'- ctx-a1-0-map.png (original name "map.png", image/png, 2 KB, from the channel messages; not shown, read it with read_attachment)',
		].join("\n"),
	);
});
