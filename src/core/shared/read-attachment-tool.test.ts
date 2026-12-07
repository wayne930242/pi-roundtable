import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createCanvas } from "canvas";
import { RECORDS } from "../attachments/attachment-dir.ts";
import { recordPath } from "../attachments/attachment-expiry.ts";
import type {
	ChannelAttachmentReader,
	ChannelAttachmentRequest,
} from "../contract/channel-attachment.ts";
import { readAttachmentExtension } from "./read-attachment-tool.ts";

let dir = "";
beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "read-attachment-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Part =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };
type Result = { content: Part[]; isError?: boolean };

function readTool(
	reader?: ChannelAttachmentReader,
): (params: Record<string, unknown>) => Promise<Result> {
	let execute: ((id: string, params: unknown) => Promise<Result>) | undefined;
	readAttachmentExtension(
		dir,
		reader,
	)({
		registerTool: (definition: { execute: typeof execute }) => {
			execute = definition.execute;
		},
	} as unknown as ExtensionAPI);
	return async (params) => {
		if (!execute) throw new Error("read_attachment did not register");
		try {
			return await execute("call", params);
		} catch (error) {
			// Pi turns a thrown error into the tool's error result.
			return {
				content: [{ type: "text", text: (error as Error).message }],
				isError: true,
			};
		}
	};
}

function picture(
	type: "image/png" | "image/jpeg",
	width = 8,
	height = width,
): Uint8Array {
	const canvas = createCanvas(width, height);
	const context = canvas.getContext("2d");
	context.fillStyle = "#336699";
	context.fillRect(0, 0, width, height);
	return new Uint8Array(
		type === "image/png"
			? canvas.toBuffer("image/png")
			: canvas.toBuffer("image/jpeg"),
	);
}

test("a stored PNG comes back as a text part and one image part", async () => {
	const bytes = picture("image/png");
	writeFileSync(join(dir, "m-0-map.png"), bytes);
	const result = await readTool()({ file: "m-0-map.png" });
	expect(result.isError).toBeFalsy();
	expect(result.content).toHaveLength(2);
	expect(result.content[0]).toEqual({
		type: "text",
		text: `"m-0-map.png" (image/png, ${bytes.length} bytes) is shown below.`,
	});
	expect(result.content[1]).toEqual({
		type: "image",
		data: Buffer.from(bytes).toString("base64"),
		mimeType: "image/png",
	});
});

test("an image is judged by its bytes, not its name, and a large one is scaled down as a turn's are", async () => {
	writeFileSync(join(dir, "m-1-photo.txt"), picture("image/jpeg", 8_100, 100));
	const result = await readTool()({ file: "m-1-photo.txt" });
	expect(result.isError).toBeFalsy();
	const image = result.content[1];
	if (image?.type !== "image") throw new Error("expected an image part");
	expect(image.mimeType).toBe("image/jpeg");
	const { loadImage } = await import("canvas");
	const loaded = await loadImage(Buffer.from(image.data, "base64"));
	expect(Math.max(loaded.width, loaded.height)).toBeLessThanOrEqual(2_000);
});

test("an upload kept from the model is still refused", async () => {
	writeFileSync(join(dir, "m-2-hidden.png"), picture("image/png"));
	mkdirSync(join(dir, RECORDS), { recursive: true });
	writeFileSync(
		recordPath(dir, "m-2-hidden.png"),
		JSON.stringify({
			name: "hidden.png",
			contentType: "image/png",
			modelImageHidden: true,
		}),
	);
	const result = await readTool()({ file: "m-2-hidden.png" });
	expect(result.isError).toBe(true);
	expect(result.content).toHaveLength(1);
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining("This image is not shown to you"),
	});
});

test("text reads as before, in pieces", async () => {
	writeFileSync(join(dir, "m-3-notes.txt"), "a".repeat(70_000));
	const result = await readTool()({ file: "m-3-notes.txt" });
	expect(result.content).toHaveLength(1);
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining(
			"[60000 of 70000 characters shown; call again with offset 60000 for more]",
		),
	});
	const rest = await readTool()({ file: "m-3-notes.txt", offset: 60_000 });
	expect(rest.content[0]).toEqual({ type: "text", text: "a".repeat(10_000) });
});

test("a PDF still reads as text", async () => {
	const pdf = [
		"%PDF-1.4",
		"1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
		"2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
		"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj",
		"4 0 obj<</Length 44>>stream\nBT /F1 12 Tf 20 100 Td (Hello PDF) Tj ET\nendstream endobj",
		"5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
		"trailer<</Root 1 0 R>>",
		"%%EOF",
	].join("\n");
	writeFileSync(join(dir, "m-4-doc.pdf"), pdf);
	const result = await readTool()({ file: "m-4-doc.pdf" });
	expect(result.content).toHaveLength(1);
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining("Hello PDF"),
	});
});

test("a file over 25 MiB is refused as before, image or not", async () => {
	const big = new Uint8Array(30 * 1024 * 1024);
	big.set(picture("image/png").subarray(0, 8));
	writeFileSync(join(dir, "m-5-big.png"), big);
	const result = await readTool()({ file: "m-5-big.png" });
	expect(result.isError).toBe(true);
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining("too large to read"),
	});
});

test("a file that is neither an image nor text is refused", async () => {
	writeFileSync(join(dir, "m-6-blob.bin"), new Uint8Array([0, 1, 2, 255]));
	const result = await readTool()({ file: "m-6-blob.bin" });
	expect(result.isError).toBe(true);
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining("not a text or PDF file"),
	});
});

/** A reader of the conversation's channel that serves `files` by message and id, recording each request. */
function channelReader(
	files: Record<string, { name: string; bytes: Uint8Array }>,
	failure?: string,
) {
	const asked: ChannelAttachmentRequest[] = [];
	const read: ChannelAttachmentReader = (request) => {
		asked.push(request);
		const file = files[`${request.messageId}/${request.attachmentId}`];
		if (failure || !file)
			return Promise.reject(
				Object.assign(
					new Error(
						"attachment 1 of message 2 in channel 3: https://cdn.example/secret",
					),
					{ code: failure ?? "not-found" },
				),
			);
		return Promise.resolve({
			id: request.attachmentId,
			name: file.name,
			contentType: "",
			size: file.bytes.byteLength,
			bytes: file.bytes,
		});
	};
	return { asked, read };
}

test("by id and message, a file of the conversation's channel is read through its reader; an image comes back as an image", async () => {
	const bytes = picture("image/png");
	const reader = channelReader({ "20/30": { name: "IMG_6658.png", bytes } });
	const result = await readTool(reader.read)({ id: "30", message: "20" });
	expect(result.isError).toBeFalsy();
	expect(reader.asked).toEqual([
		{ messageId: "20", attachmentId: "30", maxBytes: 25 * 1024 * 1024 },
	]);
	expect(result.content[0]).toEqual({
		type: "text",
		text: `"IMG_6658.png" (image/png, ${bytes.length} bytes) is shown below.`,
	});
	expect(result.content[1]).toMatchObject({
		type: "image",
		mimeType: "image/png",
	});
});

test("by id, a text file of the channel reads as text, in pieces", async () => {
	const reader = channelReader({
		"20/31": {
			name: "notes.txt",
			bytes: new TextEncoder().encode("b".repeat(70_000)),
		},
	});
	const first = await readTool(reader.read)({ id: "31", message: "20" });
	expect(first.content[0]).toMatchObject({
		text: expect.stringContaining("call again with offset 60000"),
	});
	const rest = await readTool(reader.read)({
		id: "31",
		message: "20",
		offset: 60_000,
	});
	expect(rest.content[0]).toEqual({ type: "text", text: "b".repeat(10_000) });
});

test("a context file the store already holds is read from it, and the reader is not asked", async () => {
	const bytes = picture("image/png");
	writeFileSync(join(dir, "ctx-77-0-map.png"), bytes);
	const reader = channelReader({});
	const result = await readTool(reader.read)({ id: "77" });
	expect(reader.asked).toEqual([]);
	expect(result.content[1]).toMatchObject({ type: "image" });
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining('"ctx-77-0-map.png"'),
	});
});

test("file and id together, or neither, is an error the model can read", async () => {
	const reader = channelReader({});
	for (const params of [{ file: "m-0-map.png", id: "30" }, {}]) {
		const result = await readTool(reader.read)(params);
		expect(result.isError).toBe(true);
		expect(result.content[0]).toMatchObject({
			text: expect.stringContaining("one of file or id"),
		});
	}
	expect(reader.asked).toEqual([]);
});

test("without a channel reader, an id the store does not hold cannot be read", async () => {
	const result = await readTool()({ id: "30", message: "20" });
	expect(result.isError).toBe(true);
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining("cannot read channel files by id"),
	});
	const none = await readTool(() => undefined)({ id: "30", message: "20" });
	expect(none.content[0]).toMatchObject({
		text: expect.stringContaining("cannot read channel files by id"),
	});
});

test("a read that fails says why in short words, never with an address", async () => {
	for (const [code, words] of [
		["not-found", "no such file in this channel"],
		["too-large", "too large"],
		["gone", "ask for it to be posted again"],
		["unavailable", "try again later"],
	] as const) {
		const result = await readTool(channelReader({}, code).read)({
			id: "30",
			message: "20",
		});
		expect(result.isError).toBe(true);
		const text =
			result.content[0]?.type === "text" ? result.content[0].text : "";
		expect(text).toContain(words);
		expect(text).not.toContain("https://");
	}
});
