import { type ServiceKey, serviceKey } from "../contract/services.ts";
import type {
	AccessMode,
	RunnerErrorCode,
	RunnerResults,
	RunnerStat,
} from "./protocol.ts";

/** Why a runner call failed: the runner's error code, or `unreachable` when no runner answered. */
export type RunnerFailure = RunnerErrorCode | "unreachable";

/** A runner call that failed; its message is safe to show the model. */
export class RunnerError extends Error {
	override name = "RunnerError";
	constructor(
		readonly code: RunnerFailure,
		message: string,
	) {
		super(message);
	}
}

/** One command for the runner to run in a conversation's workspace. */
export interface RunnerCommand {
	conversation: string;
	command: string;
	/** An absolute path inside the conversation's workspace. */
	cwd: string;
	timeoutMs: number;
	maxOutputBytes: number;
	/** Each piece of the merged output as it comes. */
	onData(chunk: Buffer): void;
	/** Stops the command; the call then ends with the command's exit. */
	signal?: AbortSignal;
}

/** How a command ended. */
export interface RunnerExit {
	/** The exit code, 128 + the signal's number for a killed command. */
	code: number;
	/** The output passed `maxOutputBytes` and the command was stopped there. */
	cut: boolean;
	timedOut: boolean;
}

/**
 * What the host asks of its runner, every path absolute and inside the conversation's workspace as
 * the runner names it. A failure rejects with a `RunnerError`.
 */
export interface RunnerPort {
	exec(command: RunnerCommand): Promise<RunnerExit>;
	read(conversation: string, path: string, maxBytes: number): Promise<Buffer>;
	write(
		conversation: string,
		path: string,
		data: Uint8Array,
		maxBytes: number,
	): Promise<void>;
	mkdir(conversation: string, path: string): Promise<void>;
	access(conversation: string, path: string, mode: AccessMode): Promise<void>;
	stat(conversation: string, path: string): Promise<RunnerStat>;
	detectImage(conversation: string, path: string): Promise<string | null>;
	/** Removes the conversation's workspace; false when it had none. */
	removeWorkspace(conversation: string): Promise<boolean>;
	/** Removes the workspaces unused for `keepDays`, returning their ids. */
	sweep(keepDays: number): Promise<string[]>;
	ping(): Promise<RunnerResults["ping"]>;
}

/** The host's runner, provided by the runner plugin when `runner` is configured. */
export const RUNNER: ServiceKey<RunnerPort> = serviceKey<RunnerPort>(
	"roundtable.runner",
	{
		absent:
			"No plugin provides the runner. defineRoundtable adds it when the configuration sets `runner`; a host composed by hand adds runnerPlugin() beside environment.runner.",
	},
);
