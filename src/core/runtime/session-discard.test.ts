import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { ownerAttachmentDir } from "../attachments/attachment-dir.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import { silentLogger } from "../kernel/log.ts";
import { partial } from "../testing/partial.ts";
import type { PiAgentRuntimeOptions } from "./runtime-types.ts";
import { archiveSessions } from "./session-archive.ts";
import { discardConversation, discardStretch } from "./session-discard.ts";

const channel: ChannelKey = "app:agent.guide";

/** A conversation as Pi itself keeps it, with the time it says it began. */
async function converse(dir: string, text: string) {
	const session = SessionManager.create(dir, dir);
	session.appendMessage({ role: "user", content: text, timestamp: Date.now() });
	session.appendMessage(
		partial<Parameters<SessionManager["appendMessage"]>[0]>({
			role: "assistant",
			content: [{ type: "text", text: `${text} answer` }],
			timestamp: Date.now(),
		}),
	);
	const file = session.getSessionFile();
	if (!file || !existsSync(file)) throw new Error("Pi kept no transcript");
	await Bun.sleep(5);
}

const texts = (dir: string) =>
	[...new Bun.Glob("**/*.jsonl").scanSync(dir)]
		.map(
			(file) =>
				/one|two|three|four/.exec(readFileSync(join(dir, file), "utf8"))?.[0],
		)
		.sort();

function boot() {
	const dataDir = mkdtempSync(join(tmpdir(), "discard-"));
	const dir = join(dataDir, "sessions", "app_agent_guide");
	mkdirSync(dir, { recursive: true });
	const options = partial<PiAgentRuntimeOptions>({
		dataDir,
		logger: silentLogger(),
		runner: undefined,
	});
	const attachments = ownerAttachmentDir(dataDir, channel);
	mkdirSync(attachments, { recursive: true });
	for (const name of [
		"app-1-0-one.txt",
		"app-12-0-two.txt",
		"app-12-ref-0-two.txt",
		"app-123-0-three.txt",
		"other.txt",
	])
		writeFileSync(join(attachments, name), name);
	return { dir, options, attachments };
}

const places = (dir: string) => ({ sessionDir: () => dir });

test("only the transcripts begun in the stretch and the files of its messages go", async () => {
	const { dir, options, attachments } = boot();
	await converse(dir, "one");
	archiveSessions(dir);
	const from = new Date();
	await Bun.sleep(5);
	await converse(dir, "two");
	const until = new Date();
	archiveSessions(dir);
	writeFileSync(join(dir, "archive", "note.txt"), "not a transcript");
	const unread = join(dir, "archive", "unread");
	mkdirSync(unread);
	writeFileSync(join(unread, "broken.jsonl"), "{");
	await converse(dir, "three");
	archiveSessions(dir);
	await converse(dir, "four");
	const stretch = { from, until, messages: ["app-12", "../app-1"] };
	await discardStretch(options, places(dir), channel, stretch);
	const kept = ["four", "one", "three", undefined];
	expect(texts(dir)).toEqual(kept);
	expect(readdirSync(attachments).sort()).toEqual([
		"app-1-0-one.txt",
		"app-123-0-three.txt",
		"other.txt",
	]);
	// A retry after a crash finds nothing more to do.
	await discardStretch(options, places(dir), channel, stretch);
	expect(texts(dir)).toEqual(kept);
	await discardStretch(
		options,
		places(join(dir, "missing")),
		channel,
		stretch,
	);
});

test("deleting the conversation takes its archives and files too", async () => {
	const { dir, options, attachments } = boot();
	await converse(dir, "one");
	archiveSessions(dir);
	await converse(dir, "two");
	await discardConversation(options, dir, channel);
	expect(existsSync(dir)).toBe(false);
	expect(existsSync(attachments)).toBe(false);
	await discardConversation(options, dir, channel);
});
