import { createHash } from "node:crypto";
import type { ChannelKey } from "../domain/conversation.ts";
import type { Tier } from "../identity/speakers.ts";
import {
	isConversationId,
	RUNNER_DEFAULTS,
	RUNNER_WORKSPACES,
	scratchDirOf,
	workspaceDirOf,
} from "./protocol.ts";

/** How the host reaches its runner: a container it runs itself, or a sidecar's socket. */
export type RunnerDriverConfig =
	| {
			driver: "docker";
			/** The runner image, built from `runner/Dockerfile`. */
			image: string;
			/** The container's name; default `roundtable-runner-<hash of the data directory>`. */
			name?: string;
			/** Default 1024. */
			memoryMb?: number;
			/** Default 1. */
			cpus?: number;
			/** The most processes the container runs at once; default 256. */
			pids?: number;
	  }
	| {
			driver: "socket";
			/** The runner's unix socket, in a directory only the bot's account may enter. */
			socket: string;
	  };

/** What the host's `runner` setting says, every limit optional. */
export type RunnerConfig = RunnerDriverConfig & {
	/** A command's time limit, at most 900,000; default 120,000. A tool call's own timeout is capped by it. */
	commandTimeoutMs?: number;
	/** A command's output limit; default 1 MiB. */
	maxOutputBytes?: number;
	/** A file operation's limit; default 10 MiB. */
	maxFileBytes?: number;
	/** Days a workspace is kept after its last use; default 30. */
	keepDays?: number;
	/** The tier `bash`, `read`, `edit` and `write` need in a session the runner serves; default "member". */
	minTier?: Tier;
};

/** The runner setting with its defaults filled in. */
export type RunnerSettings = RunnerDriverConfig & {
	commandTimeoutMs: number;
	maxOutputBytes: number;
	maxFileBytes: number;
	keepDays: number;
	minTier: Tier;
};

/** The docker driver's container limits unless the setting names them. */
export const RUNNER_DOCKER_DEFAULTS = Object.freeze({
	memoryMb: 1024,
	cpus: 1,
	pids: 256,
});

/** The setting with its defaults; the values themselves were checked with the configuration. */
export function runnerSettings(config: RunnerConfig): RunnerSettings {
	return Object.freeze({
		...config,
		commandTimeoutMs:
			config.commandTimeoutMs ?? RUNNER_DEFAULTS.commandTimeoutMs,
		maxOutputBytes: config.maxOutputBytes ?? RUNNER_DEFAULTS.maxOutputBytes,
		maxFileBytes: config.maxFileBytes ?? RUNNER_DEFAULTS.maxFileBytes,
		keepDays: config.keepDays ?? RUNNER_DEFAULTS.keepDays,
		minTier: config.minTier ?? "member",
	});
}

/**
 * The runner's id of the conversation whose home channel is `channel`: the channel's segment, as
 * its session directory is named, or a digest of the channel when the segment is not one the
 * runner accepts (too long).
 */
export function runnerConversationId(channel: ChannelKey): string {
	const segment = channel.replace(/[^A-Za-z0-9_-]/g, "_");
	if (isConversationId(segment)) return segment;
	return `h-${createHash("sha256").update(channel).digest("hex").slice(0, 40)}`;
}

/** Where one conversation's tools work in the runner. */
export interface RunnerWorkspace {
	/** The runner's id of the conversation. */
	conversation: string;
	/** Its workspace, the tools' working directory, as the runner names it. */
	workspace: string;
	/** Its scratch dir, the commands' `TMPDIR`, inside the workspace. */
	scratchDir: string;
}

/** The workspace of the conversation whose home channel is `channel`; `root` only for tests. */
export function runnerWorkspace(
	channel: ChannelKey,
	root: string = RUNNER_WORKSPACES,
): RunnerWorkspace {
	const conversation = runnerConversationId(channel);
	return {
		conversation,
		workspace: workspaceDirOf(conversation, root),
		scratchDir: scratchDirOf(conversation, root),
	};
}
