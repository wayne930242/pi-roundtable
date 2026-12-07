import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ChannelContext,
	ChannelContextAttachment,
	ChannelContextMessage,
} from "../contract/channel-context.ts";
import { silentLogger } from "../kernel/log.ts";
import { turnAssembly } from "../routing/turn-assembly.ts";
import { TEST_OWNER } from "../testing/owner.ts";
import {
	type CollectAttachments,
	type ContextFileOptions,
	saveContextFiles,
} from "./context-files.ts";
import { attachmentsOf } from "./turn-attachments.ts";

const MiB = 1024 * 1024;
const OPTIONS: ContextFileOptions = { max: 5, maxBytes: 10 * MiB };

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "context-files-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function file(
	id: string,
	name: string,
	patch: Partial<ChannelContextAttachment> = {},
): ChannelContextAttachment {
	return {
		id,
		name,
		contentType: "text/markdown",
		size: 12,
		url: `https://cdn.example/${id}/${name}`,
		messageId: `m-${id}`,
		...patch,
	};
}

/** A context of one message per list of files, the last list the newest. */
function context(...attachments: ChannelContextAttachment[][]): ChannelContext {
	const messages: ChannelContextMessage[] = attachments.map((files, i) => ({
		id: `m${i}`,
		authorId: "knight",
		authorName: "Knight",
		bot: true,
		owner: false,
		text: "here",
		at: new Date(1_000 + i),
		attachments: files,
	}));
	return { messages, text: "<channel-context/>" };
}

/** The core collector over a fetch that serves each URL's last path part as its body, recording what it fetched. */
function served(status = 200) {
	const fetched: string[] = [];
	const fetchImpl = (async (url: string | URL | Request) => {
		fetched.push(String(url));
		return new Response(`body of ${String(url).split("/").at(-1)}`, {
			status,
		});
	}) as unknown as typeof fetch;
	const collect: CollectAttachments = (message, into) =>
		attachmentsOf(message, into, silentLogger(), fetchImpl, {
			prepareImages: false,
		});
	return { fetched, collect };
}

test("a context .md is saved in the store under its id, marked as from the channel messages", async () => {
	const { collect } = served();
	const saved = await saveContextFiles(
		context([file("a1", "plan.md")]),
		"test:room",
		dir,
		collect,
		OPTIONS,
	);
	expect(saved.failures).toEqual([]);
	expect(saved.images).toEqual([]);
	expect(saved.files.map((f) => [f.file, f.fromContext])).toEqual([
		["ctx-a1-0-plan.md", true],
	]);
	expect(readFileSync(join(dir, "ctx-a1-0-plan.md"), "utf8")).toBe(
		"body of plan.md",
	);
});

test("without images in the options, images stay out of the store; the context names them only", async () => {
	const { fetched, collect } = served();
	const saved = await saveContextFiles(
		context([
			file("i1", "map.png", { contentType: "image/png" }),
			file("i2", "photo.JPG", { contentType: "" }),
			file("t1", "notes.txt", { contentType: "text/plain" }),
		]),
		"test:room",
		dir,
		collect,
		OPTIONS,
	);
	expect(saved.files.map((f) => f.name)).toEqual(["notes.txt"]);
	expect(fetched).toEqual(["https://cdn.example/t1/notes.txt"]);
});

test("images are saved up to their own count, the newest first, and never crowd out the documents", async () => {
	const { collect } = served();
	const images = [1, 2, 3, 4, 5].map((n) =>
		file(`i${n}`, `p${n}.png`, { contentType: "image/png" }),
	);
	const documents = [1, 2, 3, 4, 5, 6].map((n) => file(`d${n}`, `d${n}.md`));
	const saved = await saveContextFiles(
		context(documents, images),
		"test:room",
		dir,
		collect,
		{ ...OPTIONS, images: 4 },
	);
	expect(saved.files.map((f) => f.name)).toEqual([
		"p1.png",
		"p2.png",
		"p3.png",
		"p4.png",
		"d1.md",
		"d2.md",
		"d3.md",
		"d4.md",
		"d5.md",
	]);
	expect(saved.images).toEqual([]);
});

test("at most max files are saved, the newest messages first", async () => {
	const { collect } = served();
	const older = [1, 2, 3].map((n) => file(`old${n}`, `old${n}.md`));
	const newer = [1, 2, 3].map((n) => file(`new${n}`, `new${n}.md`));
	const saved = await saveContextFiles(
		context(older, newer),
		"test:room",
		dir,
		collect,
		OPTIONS,
	);
	expect(saved.files.map((f) => f.name)).toEqual([
		"new1.md",
		"new2.md",
		"new3.md",
		"old1.md",
		"old2.md",
	]);
});

test("a file over maxBytes is named as not saved and never fetched, and leaves its place to the next", async () => {
	const { fetched, collect } = served();
	const saved = await saveContextFiles(
		// The big file is the newest; the older small one takes the only place.
		context(
			[file("small", "small.md")],
			[file("big", "dump.log", { size: 10 * MiB + 1 })],
		),
		"test:room",
		dir,
		collect,
		{ ...OPTIONS, max: 1 },
	);
	expect(saved.files.map((f) => f.name)).toEqual(["small.md"]);
	expect(fetched).toEqual(["https://cdn.example/small/small.md"]);
	expect(saved.failures).toEqual([
		{
			name: "dump.log",
			reason: `larger than 10 MiB (${10 * MiB + 1} bytes); not saved from the channel messages`,
			fromReference: false,
		},
	]);
});

test("a file an earlier turn saved is listed again, not fetched again", async () => {
	writeFileSync(join(dir, "ctx-a1-0-plan.md"), "saved before");
	const { fetched, collect } = served();
	const saved = await saveContextFiles(
		context([file("a1", "plan.md")]),
		"test:room",
		dir,
		collect,
		OPTIONS,
	);
	expect(fetched).toEqual([]);
	expect(saved.failures).toEqual([]);
	expect(saved.files.map((f) => [f.file, f.size, f.fromContext])).toEqual([
		["ctx-a1-0-plan.md", "saved before".length, true],
	]);
});

test("a store replaced with a symlink is never listed through; the collector is asked again", async () => {
	const elsewhere = join(dir, "elsewhere");
	mkdirSync(elsewhere);
	writeFileSync(join(elsewhere, "ctx-a1-0-plan.md"), "not the store's");
	const store = join(dir, "attachments");
	symlinkSync(elsewhere, store);
	const asked: string[] = [];
	const saved = await saveContextFiles(
		context([file("a1", "plan.md")]),
		"test:room",
		store,
		async (message) => {
			asked.push(message.messageId);
			return { files: [], images: [], failures: [] };
		},
		OPTIONS,
	);
	expect(asked).toEqual(["ctx-a1"]);
	expect(saved.files).toEqual([]);
});

test("no channel context saves nothing", async () => {
	const { collect } = served();
	expect(
		await saveContextFiles(undefined, "test:room", dir, collect, OPTIONS),
	).toEqual({ files: [], failures: [], images: [] });
});

test("a turn assembly with context files that could never work is refused when it is built", () => {
	for (const files of [
		{ max: -1, maxBytes: 1 },
		{ max: 1.5, maxBytes: 1 },
		{ max: 1, maxBytes: 0 },
		{ max: 1, maxBytes: 1, images: 5 },
		{ max: 1, maxBytes: 1, images: -1 },
	])
		expect(() =>
			turnAssembly({
				attachmentDir: () => dir,
				logger: silentLogger(),
				context: { read: async () => undefined, files },
			}),
		).toThrow(/context files/);
	expect(() =>
		turnAssembly({
			attachmentDir: () => dir,
			logger: silentLogger(),
			context: {
				read: async () => undefined,
				files: { max: 0, maxBytes: 1, images: 4 },
			},
		}),
	).not.toThrow();
});

test("without a collector of its own, a turn saves the context's files through the core collector, its images undecoded and not carried", async () => {
	const { fetched } = served();
	const fetchImpl = (async (url: string | URL | Request) => {
		fetched.push(String(url));
		return new Response("not really a png");
	}) as unknown as typeof fetch;
	const assembly = turnAssembly({
		attachmentDir: () => dir,
		logger: silentLogger(),
		fetchImpl,
		context: {
			read: async () =>
				context([
					file("i1", "map.png", { contentType: "image/png" }),
					file("d1", "rules.md"),
				]),
			files: { max: 5, maxBytes: 10 * MiB, images: 4 },
		},
	});
	const turn = await assembly.turn(
		{
			channel: "test:room",
			messageId: "m",
			authorId: "1",
			authorName: "Riley",
			authorIsBot: false,
			isDirect: false,
			mentionsBot: true,
			repliesToBot: false,
			text: "hi",
			attachments: [],
		},
		{ forwarder: TEST_OWNER },
	);
	expect(turn.attachments.files.map((f) => f.file)).toEqual([
		"ctx-i1-0-map.png",
		"ctx-d1-0-rules.md",
	]);
	// An image that cannot be decoded is no failure here: the turn never shows it.
	expect(turn.attachments.failures).toEqual([]);
	expect(turn.attachments.images).toEqual([]);
	expect(fetched).toHaveLength(2);
});
