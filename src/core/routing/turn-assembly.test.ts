import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withAttachmentsBlock } from "../attachments/prompt-block.ts";
import type {
	ChannelContext,
	ChannelContextOptions,
} from "../contract/channel-context.ts";
import type { InboundMessage } from "../contract/channels.ts";
import type { ModelImage } from "../domain/attachment.ts";
import { type Logger, silentLogger } from "../kernel/log.ts";
import { TEST_OWNER } from "../testing/owner.ts";
import { turnAssembly } from "./turn-assembly.ts";

const dir = mkdtempSync(join(tmpdir(), "turn-assembly-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

/** A silent logger that keeps the messages of its warnings. */
function recordingLogger(warned: string[]): Logger {
	const logger = silentLogger();
	return Object.assign(logger, {
		warn: (_fields: object, msg?: string) => void warned.push(msg ?? ""),
	});
}

const image = (data: string): ModelImage => ({ data, mimeType: "image/png" });

function message(patch: Partial<InboundMessage> = {}): InboundMessage {
	return {
		channel: "test:10",
		messageId: `m${Math.random().toString(36).slice(2)}`,
		authorId: "1",
		authorName: "Riley",
		authorIsBot: false,
		isDirect: false,
		mentionsBot: true,
		repliesToBot: false,
		text: "look at this",
		attachments: [],
		...patch,
	};
}

/** Serves a PNG for every URL. */
const pngs = (async () => new Response(PNG)) as unknown as typeof fetch;

function reader(context: ChannelContext | undefined) {
	const calls: (ChannelContextOptions | undefined)[] = [];
	return {
		calls,
		read: async (_m: InboundMessage, options?: ChannelContextOptions) => {
			calls.push(options);
			return context;
		},
	};
}

const pngRef = (name: string) => ({
	url: `https://files.test/${name}`,
	name,
	size: PNG.length,
	contentType: "image/png",
});

test("a turn is the message with its reference and the context block; own images come before the context's, and the pictures note follows the block", async () => {
	const context = reader({
		messages: [],
		text: "BLOCK",
		images: [image("c1"), image("c2"), image("c3"), image("c4")],
	});
	const assembly = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		fetchImpl: pngs,
		context: { read: context.read },
	});
	const turn = await assembly.turn(
		message({
			attachments: [pngRef("own.png")],
			reference: { text: "quoted", attachments: [] },
		}),
		{ forwarder: TEST_OWNER },
	);
	expect(turn.text).toStartWith(
		"look at this\n\n## The message this replies to\nquoted\n\nBLOCK\nPictures posted in the channel messages",
	);
	// The turn's own image first, then three of the context's: four in all.
	expect(turn.attachments.images).toHaveLength(4);
	expect(turn.attachments.images.slice(1)).toEqual([
		image("c1"),
		image("c2"),
		image("c3"),
	]);
	expect(turn.attachments.files.map((f) => f.name)).toEqual(["own.png"]);
	// No `## Attachments` block: the runtime appends it.
	expect(turn.text).not.toContain("## Attachments");
	// With nothing in the policy, the reader is called without options.
	expect(context.calls).toEqual([undefined]);
});

test("an owner-like call names the forwarder of a forward and carries the context's images", async () => {
	const context = reader({
		messages: [],
		text: "BLOCK",
		images: [image("c1")],
	});
	const assembly = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		context: { read: context.read },
	});
	const turn = await assembly.turn(
		message({
			forwarded: {
				source: "test:5",
				url: "https://chat.test/5/1",
				text: "the forward",
			},
		}),
		{ forwarder: TEST_OWNER },
	);
	expect(turn.text).toContain("## Forwarded by Riley from test:5");
	expect(turn.text).toContain("Pictures posted in the channel messages");
	expect(turn.attachments.images).toEqual([image("c1")]);
});

test("a context without images, or one whose images do not fit, adds no pictures note", async () => {
	const plain = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		context: { read: reader({ messages: [], text: "BLOCK" }).read },
	});
	expect((await plain.turn(message(), { forwarder: TEST_OWNER })).text).toBe(
		"look at this\n\nBLOCK",
	);
	const crowded = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		fetchImpl: pngs,
		context: {
			read: reader({ messages: [], text: "BLOCK", images: [image("c1")] }).read,
		},
	});
	const full = await crowded.turn(
		message({
			attachments: ["a", "b", "c", "d"].map((n) => pngRef(`${n}.png`)),
		}),
		{ forwarder: TEST_OWNER },
	);
	expect(full.attachments.images).toHaveLength(4);
	expect(full.attachments.images).not.toContainEqual(image("c1"));
	expect(full.text).not.toContain("Pictures posted");
});

test("steer never reads the channel context, and context: false skips it for one call", async () => {
	const context = reader({ messages: [], text: "BLOCK" });
	const assembly = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		context: { read: context.read },
	});
	const steered = await assembly.steer(message(), { forwarder: TEST_OWNER });
	expect(steered.text).toBe("look at this");
	const round = await assembly.turn(message(), {
		forwarder: TEST_OWNER,
		context: false,
	});
	expect(round.text).toBe("look at this");
	expect(context.calls).toEqual([]);
});

test("a policy's read options reach the reader", async () => {
	const context = reader(undefined);
	const assembly = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		context: { read: context.read, options: { keep: 3 } },
	});
	await assembly.turn(message(), { forwarder: TEST_OWNER });
	expect(context.calls).toEqual([{ keep: 3 }]);
});

test("a context read that fails is logged and the turn runs without it; context: false reads nothing", async () => {
	const records: string[] = [];
	const failing = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger(records),
		context: {
			read: async () => {
				throw new Error("down");
			},
		},
	});
	const turn = await failing.turn(message(), { forwarder: TEST_OWNER });
	expect(turn.text).toBe("look at this");
	expect(records).toContain(
		"channel context not read; the turn runs without it",
	);
	const none = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		context: false,
	});
	expect((await none.turn(message(), { forwarder: TEST_OWNER })).text).toBe(
		"look at this",
	);
});

test("a surface that made a message's files reads them itself, within its byte cap, and nothing is fetched", async () => {
	const fetched: string[] = [];
	const read: string[] = [];
	const assembly = turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		fetchImpl: (async (url: string) => {
			fetched.push(url);
			return new Response(PNG);
		}) as unknown as typeof fetch,
		surfaces: {
			of: () =>
				({
					maxAttachmentBytes: 5,
					readAttachment: async (channel: string, ref: { name: string }) => {
						read.push(`${channel} ${ref.name}`);
						return new TextEncoder().encode("hi");
					},
				}) as never,
		},
		context: false,
	});
	const turn = await assembly.turn(
		message({
			attachments: [
				{ url: "https://files.test/a.txt", name: "a.txt", size: 2 },
				{ url: "https://files.test/b.txt", name: "b.txt", size: 50 },
			],
		}),
		{ forwarder: TEST_OWNER },
	);
	expect(read).toEqual(["test:10 a.txt"]);
	expect(fetched).toEqual([]);
	expect(turn.attachments.files.map((f) => f.name)).toEqual(["a.txt"]);
	expect(turn.attachments.failures.map((f) => f.name)).toEqual(["b.txt"]);
});

test("context files: an image and a PDF of the channel messages are saved through the given collector, the image is not carried, and the block names both as from the channel messages", async () => {
	const store = mkdtempSync(join(dir, "ctx-"));
	const collected: string[] = [];
	const collect = async (m: InboundMessage, into: string) => {
		const files = m.attachments.map((ref, index) => {
			const file = `${m.messageId}-${index}-${ref.name}`;
			writeFileSync(join(into, file), "bytes");
			collected.push(file);
			return {
				name: ref.name,
				file,
				path: join(into, file),
				contentType: ref.contentType ?? "application/octet-stream",
				size: 5,
				fromReference: false,
			};
		});
		// A collector that prepares images, as the sandbox's does: the turn still carries none of them.
		const images = files
			.filter((f) => f.contentType.startsWith("image/"))
			.map((f) => image(f.file));
		return { files, images, failures: [] };
	};
	const context: ChannelContext = {
		messages: [
			{
				id: "c1",
				authorId: "2",
				authorName: "Bo",
				bot: false,
				owner: false,
				text: "here",
				at: new Date(1),
				attachments: [
					{
						id: "a1",
						name: "map.png",
						contentType: "image/png",
						size: 5,
						url: "https://files.test/map.png",
						messageId: "c1",
					},
					{
						id: "a2",
						name: "rules.pdf",
						contentType: "application/pdf",
						size: 5,
						url: "https://files.test/rules.pdf",
						messageId: "c1",
					},
				],
			},
		],
		text: "BLOCK",
	};
	const assembly = turnAssembly({
		attachmentDir: () => store,
		logger: recordingLogger([]),
		collect,
		context: {
			read: async () => context,
			files: { max: 5, maxBytes: 10 * 1024 * 1024, images: 4 },
		},
	});
	const turn = await assembly.turn(message(), { forwarder: TEST_OWNER });
	expect(collected.sort()).toEqual(["ctx-a1-0-map.png", "ctx-a2-0-rules.pdf"]);
	expect(turn.attachments.images).toEqual([]);
	expect(turn.text).not.toContain("Pictures posted");
	const block = withAttachmentsBlock(turn.text, turn.attachments);
	for (const name of ["ctx-a1-0-map.png", "ctx-a2-0-rules.pdf"])
		expect(block).toContain(name);
	expect(
		block.match(
			/from the channel messages; not shown, read it with read_attachment/g,
		),
	).toHaveLength(2);
});

test("images unset leaves the reader to the host's setting; a policy's images are passed as attachments.images over its options", async () => {
	const unset = reader(undefined);
	await turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		context: { read: unset.read, options: { keep: 3 } },
	}).turn(message(), { forwarder: TEST_OWNER });
	expect(unset.calls).toEqual([{ keep: 3 }]);
	const none = reader(undefined);
	await turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		context: { read: none.read, images: 0 },
	}).turn(message(), { forwarder: TEST_OWNER });
	expect(none.calls).toEqual([{ attachments: { images: 0 } }]);
	const two = reader(undefined);
	await turnAssembly({
		attachmentDir: () => dir,
		logger: recordingLogger([]),
		context: {
			read: two.read,
			options: { keep: 3, attachments: { maxBytes: 5_000 } },
			images: 2,
		},
	}).turn(message(), { forwarder: TEST_OWNER });
	expect(two.calls).toEqual([
		{ keep: 3, attachments: { maxBytes: 5_000, images: 2 } },
	]);
});

test("a policy's images outside 0 to 4 are refused when the assembly is built", () => {
	for (const images of [-1, 5, 1.5])
		expect(() =>
			turnAssembly({
				attachmentDir: () => dir,
				logger: recordingLogger([]),
				context: { read: async () => undefined, images },
			}),
		).toThrow(/images/);
});
