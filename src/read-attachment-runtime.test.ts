import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createCanvas } from "canvas";
import { Type } from "typebox";
import { ownerAttachmentDir } from "./core/attachments/attachment-dir.ts";
import type {
	ChannelAttachmentBytes,
	ChannelAttachmentRequest,
} from "./core/contract/channel-attachment.ts";
import type { ChannelKey } from "./core/domain/conversation.ts";
import type { TurnProgress } from "./core/domain/progress.ts";
import type { TransientTask } from "./core/domain/sessions.ts";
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

async function fixture(
	steps: FauxResponseStep[],
	options: Partial<TransientTask> = {},
	onProgress?: (event: TurnProgress) => void,
) {
	const events: TurnProgress[] = [];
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
						name: "probe",
						phase: "tools",
						snapshot: () => ({
							revision: 0,
							factory: (session) => (pi) => {
								// Runs a task beside the conversation that may read attachments, as a worker does.
								pi.registerTool({
									name: "probe_task",
									label: "probe_task",
									description: "Run a task beside this conversation.",
									parameters: Type.Object({}),
									execute: async () => {
										const report = await session.runTask({
											selection: { tools: ["read_attachment"], groups: [] },
											text: "read the picture",
											timeoutMs: 10_000,
											exclude: [],
											...options,
										});
										return {
											content: [{ type: "text", text: report }],
											details: undefined,
										};
									},
								});
							},
						}),
					},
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
					progress: (_channel, event) => {
						events.push(event);
						onProgress?.(event);
					},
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
		events,
		dir,
		run: () =>
			harness.turns.run({
				channel: "fake:10",
				kind: "owner",
				text: "what is in the picture?",
				speaker: OWNER_SPEAKER,
				selection: {
					id: "read",
					tools: ["read_attachment", "probe_task"],
					groups: [],
				},
			}),
		close: async () => {
			await harness.stop();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

type Context = {
	messages: readonly { role: string; isError?: boolean; content?: unknown }[];
};

/** Records the last tool result the model got. */
function record(context: Context, seen: ToolSeen[]): void {
	const result = context.messages.findLast((m) => m.role === "toolResult");
	const parts = (result?.content ?? []) as { type: string; text?: string }[];
	seen.push({
		text: parts.map((p) => p.text ?? "").join(""),
		images: parts.filter((p) => p.type === "image").length,
		isError: result?.isError === true,
	});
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

for (const preAborted of [true, false]) {
	test(`cancellation closes worker tools and still calls onFinished (pre-aborted: ${preAborted})`, async () => {
		const controller = new AbortController();
		if (preAborted) controller.abort();
		const finished: string[][] = [];
		const f = await fixture(
			[
				fauxAssistantMessage(fauxToolCall("probe_task", {}), {
					stopReason: "toolUse",
				}),
				...(preAborted
					? []
					: [
							fauxAssistantMessage(
								fauxToolCall("read_attachment", { file: "notes.txt" }),
								{ stopReason: "toolUse" },
							),
						]),
				fauxAssistantMessage("Done."),
			],
			{
				signal: controller.signal,
				reportToolProgress: true,
				onFinished: (calls) => finished.push([...calls]),
			},
			(event) => {
				if (event.type === "tool_start" && event.tool === "read_attachment")
					controller.abort();
			},
		);
		try {
			expect((await f.run()).ok).toBe(true);
			expect(finished).toEqual([preAborted ? [] : ["read_attachment"]]);
			const child = f.events.filter(
				(e) => e.type !== "text" && e.tool === "read_attachment",
			);
			expect(child).toHaveLength(preAborted ? 0 : 2);
			if (!preAborted)
				expect(child[1]).toMatchObject({ type: "tool_end", ok: false });
		} finally {
			await f.close();
		}
	});
}

for (const optIn of [true, false]) {
	test(`a worker shares only tool status with its turn (opt-in: ${optIn})`, async () => {
		const f = await fixture(
			[
				fauxAssistantMessage(fauxToolCall("probe_task", {}, { id: "same" }), {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage(
					[
						fauxText("private delta"),
						fauxToolCall(
							"read_attachment",
							{ file: "private.txt" },
							{ id: "same" },
						),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("private report"),
				fauxAssistantMessage("Done."),
			],
			optIn ? { reportToolProgress: true } : {},
		);
		try {
			expect((await f.run()).ok).toBe(true);
			const tools = f.events.filter((e) => e.type !== "text");
			expect(tools.map((e) => e.tool)).toEqual(
				optIn
					? ["probe_task", "read_attachment", "read_attachment", "probe_task"]
					: ["probe_task", "probe_task"],
			);
			expect(JSON.stringify(f.events)).not.toContain("private");
			if (optIn) {
				const id = tools[1]?.id;
				if (!id) throw new Error("missing worker call id");
				expect(id).not.toBe(tools[0]?.id);
				expect(tools.slice(1, 3)).toEqual([
					{ type: "tool_start", tool: "read_attachment", id },
					{ type: "tool_end", tool: "read_attachment", id, ok: false },
				]);
			}
		} finally {
			await f.close();
		}
	});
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

test("a task beside a turn of fake:10 reads no channel file by id; its store's files, saved context files too, it still reads", async () => {
	const seen: ToolSeen[] = [];
	const call = (args: Record<string, string>) =>
		fauxAssistantMessage(fauxToolCall("read_attachment", args), {
			stopReason: "toolUse",
		});
	const f = await fixture([
		fauxAssistantMessage(fauxToolCall("probe_task", {}), {
			stopReason: "toolUse",
		}),
		// The task's session.
		call({ id: "30", message: "20" }),
		(context: Context) => {
			record(context, seen);
			return call({ id: "40" });
		},
		(context: Context) => {
			record(context, seen);
			return call({ file: "m-0-notes.txt" });
		},
		(context: Context) => {
			record(context, seen);
			return fauxAssistantMessage("Task done.");
		},
		// The turn again.
		fauxAssistantMessage("Done."),
	]);
	try {
		const store = ownerAttachmentDir(f.dir, "fake:10");
		mkdirSync(store, { recursive: true });
		writeFileSync(join(store, "ctx-40-0-map.png"), png());
		writeFileSync(join(store, "m-0-notes.txt"), "the notes");
		expect((await f.run()).ok).toBe(true);
		expect(f.asked).toEqual([]);
		expect(seen).toEqual([
			{
				text: expect.stringContaining("cannot read channel files by id"),
				images: 0,
				isError: true,
			},
			{
				text: expect.stringContaining('"ctx-40-0-map.png" (image/png'),
				images: 1,
				isError: false,
			},
			{ text: "the notes", images: 0, isError: false },
		]);
	} finally {
		await f.close();
	}
});
