import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createCanvas } from "canvas";
import { readAttachmentExtension } from "pi-roundtable/kit";
import { piModelInput } from "../src/pi-model-input.ts";

type Part =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };
type Result = { content: Part[]; isError?: boolean };

let dir = "";
beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "worker-read-attachment-"));
	const canvas = createCanvas(4, 4);
	canvas.getContext("2d").fillRect(0, 0, 4, 4);
	// A channel image the host saved into the party store for this turn, under its id.
	writeFileSync(join(dir, "ctx-1234-0-a.png"), canvas.toBuffer("image/png"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The worker's read_attachment, as `pi-main` registers it: the store only, no channel reader. */
async function read(params: Record<string, unknown>): Promise<Result> {
	let execute: ((id: string, params: unknown) => Promise<Result>) | undefined;
	readAttachmentExtension(dir)({
		registerTool: (definition: { execute: typeof execute }) => {
			execute = definition.execute;
		},
	} as unknown as ExtensionAPI);
	if (!execute) throw new Error("read_attachment did not register");
	return execute("call", params);
}

test("the worker reads a saved channel image by its id, as an image the model input accepts in a tool result", async () => {
	const result = await read({ id: "1234" });
	const [line, image] = result.content;
	if (line?.type !== "text" || image?.type !== "image")
		throw new Error("expected a text part and an image part");
	expect(line.text).toContain('"ctx-1234-0-a.png" (image/png');
	// The tool result as the bridge sends it upstream, Anthropic's way.
	const content = [
		{ type: "text", text: line.text },
		{
			type: "image",
			source: {
				type: "base64",
				data: image.data,
				media_type: image.mimeType,
			},
		},
	];
	const body = piModelInput(
		{
			messages: [
				{ role: "user", content: "what is in the picture?" },
				{
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: "toolu_1",
							name: "read_attachment",
							input: { id: "1234" },
						},
					],
				},
				{
					role: "user",
					content: [{ type: "tool_result", tool_use_id: "toolu_1", content }],
				},
			],
		},
		"host",
		false,
	);
	const messages = body.messages as { content: unknown }[];
	expect(messages[2]?.content).toEqual([
		{ type: "tool_result", tool_use_id: "toolu_1", content },
	]);
});

test("without a channel reader, an id the store does not hold is refused in words", async () => {
	await expect(read({ id: "999", message: "1" })).rejects.toThrow(
		"cannot read channel files by id",
	);
});
