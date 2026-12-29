import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
	discardConversationFiles,
	listDir,
	ownerAttachmentDir,
	removeIfEmpty,
} from "../attachments/attachment-dir.ts";
import type { AgentRuntime } from "../contract/runtime.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import { removeRunnerWorkspace } from "../runner/runner-session.ts";
import type { PiAgentRuntimeOptions } from "./runtime-types.ts";
import type { SessionFactory } from "./session-factory.ts";

/** A part of a conversation between two restarts. */
type EndedStretch = Parameters<NonNullable<AgentRuntime["discardEnded"]>>[1];

/** Enough of a transcript for its first line, which says when the conversation began. */
const HEADER_BYTES = 4096;

/** When Pi began the conversation of a transcript; undefined for a file that does not say. */
function begunAt(path: string): number | undefined {
	const file = openSync(path, "r");
	try {
		const bytes = Buffer.alloc(HEADER_BYTES);
		const length = readSync(file, bytes, 0, HEADER_BYTES, 0);
		const [line = ""] = bytes.toString("utf8", 0, length).split("\n", 1);
		const header: unknown = JSON.parse(line);
		if (typeof header !== "object" || !header || !("timestamp" in header))
			return undefined;
		const at = Date.parse(String(header.timestamp));
		return Number.isNaN(at) ? undefined : at;
	} catch {
		return undefined;
	} finally {
		closeSync(file);
	}
}

/**
 * Removes the archived transcripts of the conversations begun within the stretch, from its start up
 * to its end. The transcript the conversation continues now is not in an archive and stays.
 */
async function discardTranscripts(
	dir: string,
	{ from, until }: Pick<EndedStretch, "from" | "until">,
): Promise<number> {
	const archive = join(dir, "archive");
	if (!existsSync(archive)) return 0;
	let removed = 0;
	for (const entry of readdirSync(archive, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const folder = join(archive, entry.name);
		for (const file of readdirSync(folder)) {
			if (!file.endsWith(".jsonl")) continue;
			const at = begunAt(join(folder, file));
			if (at === undefined || at < from.getTime()) continue;
			if (until && at >= until.getTime()) continue;
			await rm(join(folder, file), { force: true });
			removed++;
		}
		await removeIfEmpty(folder);
	}
	return removed;
}

/** Removes the files that turns on exactly these messages downloaded: each is named "<message id>-…". */
async function discardMessageFiles(
	dir: string,
	messages: readonly string[],
): Promise<void> {
	const wanted = new Set(messages);
	for (const file of await listDir(dir)) {
		// "<surface>-<number>", the form every surface with a numbered log gives its message ids.
		const id = /^[^-]+-\d+(?=-)/.exec(file)?.[0];
		if (id !== undefined && wanted.has(id))
			await rm(join(dir, file), { force: true });
	}
}

/** Removes every file the runtime keeps for a conversation, its archives included. */
export async function discardConversation(
	options: PiAgentRuntimeOptions,
	dir: string,
	channel: ChannelKey,
): Promise<void> {
	await rm(dir, { recursive: true, force: true });
	await discardConversationFiles(options.dataDir, channel);
	await removeRunnerWorkspace(options, channel);
	options.logger.info({ channel }, "conversation deleted");
}

/** Removes what one ended stretch of a conversation left; what it continues now stays. */
export async function discardStretch(
	options: PiAgentRuntimeOptions,
	places: Pick<SessionFactory, "sessionDir">,
	channel: ChannelKey,
	ended: EndedStretch,
): Promise<void> {
	const transcripts = await discardTranscripts(
		places.sessionDir(channel),
		ended,
	);
	await discardMessageFiles(
		ownerAttachmentDir(options.dataDir, channel),
		ended.messages,
	);
	options.logger.info(
		{ channel, transcripts },
		"an ended conversation was deleted",
	);
}
