import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createCanvas } from "canvas";
import { Type } from "typebox";
import type {
	ChannelAttachmentBytes,
	ChannelAttachmentRequest,
} from "./core/contract/channel-attachment.ts";
import type { ChannelKey } from "./core/domain/conversation.ts";
import { definePlugin } from "./core/plugin-api/define.ts";
import { PiAgentRuntime } from "./core/runtime/pi-agent-runtime.ts";
import { OWNER_SPEAKER, testPlugin } from "./testing.ts";

function png(): Uint8Array {
	const canvas = createCanvas(4, 4);
	const context = canvas.getContext("2d");
	context.fillStyle = "#336699";
	context.fillRect(0, 0, 4, 4);
	return new Uint8Array(canvas.toBuffer("image/png"));
}

/** The files of the surface, by channel: one image posted in fake:10, one in fake:11. */
const FILES: Record<string, { name: string; bytes: Uint8Array }> = {
	"fake:10/20/30": { name: "IMG_6658.png", bytes: png() },
	"fake:11/21/31": { name: "elsewhere.png", bytes: png() },
};

/** What the model reads back from the tool: its text, and how many image parts came with it. */
interface ToolSeen {
	text: string;
	images: number;
	isError: boolean;
}

async function fixture(steps: FauxResponseStep[]) {
	const dir = mkdtempSync(join(tmpdir(), "roundtable-read-attachment-"));
	const core = createFauxCore({ provider: "faux", models: [{ id: "faux-1" }] });
	core.setResponses(steps);
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	modelRuntime.registerProvider("faux", {
		api: core.api,
		apiKey: "test",
		baseUrl: "http://faux.invalid",
		streamSimple: core.streamSimple,
		models: [
			{
				id: "faux-1",
				name: "Faux",
				reasoning: false,
				input: ["text", "image"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100_000,
				maxTokens: 1_000,
			},
		],
	});
	const asked: string[] = [];
	const harness = await testPlugin(
		definePlugin({
			name: "read-by-id",
			providers: {
				runtime: (deps) =>
					new PiAgentRuntime({
						owner: {
							...deps.owner,
							pronouns: {
								subject: "they",
								object: "them",
								possessive: "their",
							},
						},
						agentDir: dir,
						dataDir: dir,
						modelRuntime,
						model: { provider: "faux", id: "faux-1" },
						thinking: "off",
						effort: { judge: async () => "off" },
						sessions: deps.sessions,
						logger: deps.logger,
						confirmations: deps.confirmations,
						...(deps.channelAttachment
							? { channelAttachment: deps.channelAttachment }
							: {}),
					}),
			},
			setup: () => ({
				sessionTools: [
					{
						name: "compactor",
						phase: "tools",
						snapshot: () => ({
							revision: 0,
							factory: () => (pi) => {
								// This isolated plugin test has no host compactor; preflight still requires its tool.
								pi.registerTool({
									name: "compact_session",
									label: "compact_session",
									description: "Test compactor registration.",
									parameters: Type.Object({}),
									execute: async () => {
										throw new Error("Compaction is not scripted here.");
									},
								});
							},
						}),
					},
				],
			}),
		}),
		{
			surfaces: [
				{
					surface: "fake",
					start: async () => undefined,
					sendReply: async () => undefined,
					// The surface serves a file only with a message of the channel it is asked about.
					readChannelAttachment: async (
						channel: ChannelKey,
						request: ChannelAttachmentRequest,
					): Promise<ChannelAttachmentBytes> => {
						asked.push(channel);
						const file =
							FILES[`${channel}/${request.messageId}/${request.attachmentId}`];
						if (!file)
							throw Object.assign(new Error("no such file"), {
								code: "not-found",
							});
						return {
							id: request.attachmentId,
							name: file.name,
							contentType: "image/png",
							size: file.bytes.byteLength,
							bytes: file.bytes,
						};
					},
				},
			],
		},
	);
	return {
		asked,
		run: () =>
			harness.turns.run({
				channel: "fake:10",
				kind: "owner",
				text: "what is in the picture?",
				speaker: OWNER_SPEAKER,
				selection: { id: "read", tools: ["read_attachment"], groups: [] },
			}),
		close: async () => {
			await harness.stop();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

/** Calls read_attachment, then records what came back before answering. */
function reading(args: Record<string, string>, seen: ToolSeen[]) {
	return [
		fauxAssistantMessage(fauxToolCall("read_attachment", args), {
			stopReason: "toolUse",
		}),
		(context: {
			messages: readonly {
				role: string;
				isError?: boolean;
				content?: unknown;
			}[];
		}) => {
			const result = context.messages.findLast((m) => m.role === "toolResult");
			const parts = (result?.content ?? []) as {
				type: string;
				text?: string;
			}[];
			seen.push({
				text: parts.map((p) => p.text ?? "").join(""),
				images: parts.filter((p) => p.type === "image").length,
				isError: result?.isError === true,
			});
			return fauxAssistantMessage("Done.");
		},
	] as FauxResponseStep[];
}

test("in a turn of fake:10, read_attachment by id reaches the surface with fake:10 and the model gets the image", async () => {
	const seen: ToolSeen[] = [];
	const f = await fixture(reading({ id: "30", message: "20" }, seen));
	try {
		const ran = await f.run();

		expect(ran.ok).toBe(true);
		expect(f.asked).toEqual(["fake:10"]);
		expect(seen).toEqual([
			{
				text: expect.stringContaining('"IMG_6658.png" (image/png'),
				images: 1,
				isError: false,
			},
		]);
	} finally {
		await f.close();
	}
});

test("a file posted in another channel is not found from fake:10", async () => {
	const seen: ToolSeen[] = [];
	const f = await fixture(reading({ id: "31", message: "21" }, seen));
	try {
		await f.run();
		expect(f.asked).toEqual(["fake:10"]);
		expect(seen).toEqual([
			{
				text: expect.stringContaining("no such file in this channel"),
				images: 0,
				isError: true,
			},
		]);
	} finally {
		await f.close();
	}
});
