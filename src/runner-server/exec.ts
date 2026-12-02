import { spawn } from "node:child_process";
import { constants } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

/** The search path every command gets; the image installs everything under it. */
export const COMMAND_PATH =
	"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/** The only environment names a command sees. */
export const COMMAND_ENV_NAMES = [
	"PATH",
	"HOME",
	"TMPDIR",
	"LANG",
	"TERM",
] as const;

/** A command's whole environment: nothing of the server's own, no credential, no host variable. */
export function commandEnv(
	dir: string,
): Record<(typeof COMMAND_ENV_NAMES)[number], string> {
	return {
		PATH: COMMAND_PATH,
		HOME: dir,
		TMPDIR: join(dir, ".tmp"),
		LANG: "C.UTF-8",
		TERM: "dumb",
	};
}

/**
 * The argv that runs a command: bash reads the script from fd 3, closes it, and evaluates it, so
 * the command's text is never an argument, which every uid could read in `/proc/<pid>/cmdline`
 * while it runs. (The arguments of the programs the script starts, such as `python3 -c ...`, are
 * theirs and stay readable there.) `/dev/fd/3` cannot be opened instead: Node's pipes are
 * sockets, and a socket cannot be reopened by path.
 */
export const COMMAND_ARGV: readonly string[] = Object.freeze([
	"bash",
	"-c",
	'IFS= read -r -d "" __roundtable_script <&3; exec 3<&-; eval "$__roundtable_script"',
]);

export interface CommandRun {
	argv: readonly string[];
	/** Written to the command's fd 3 and closed, for `COMMAND_ARGV` to read. */
	script?: string;
	cwd: string;
	env: Record<string, string>;
	timeoutMs: number;
	maxOutputBytes: number;
	signal: AbortSignal;
	onData(chunk: Uint8Array): void;
}

export interface CommandResult {
	/** The exit code, or 128 + the signal's number when the command was killed. */
	code: number;
	cut: boolean;
	timedOut: boolean;
}

/** How long output may still arrive after the main process ended and its group was killed. */
const DRAIN_MS = 1_000;

function signalCode(signal: NodeJS.Signals | null): number {
	const number = signal ? constants.signals[signal] : undefined;
	return 128 + (number ?? 9);
}

/**
 * Runs one command in a process group of its own, streaming stdout and stderr together. Past
 * `maxOutputBytes` the output is cut at the limit and the group killed; at the timeout or an abort
 * the group is killed. Once the main process ends its group is killed and `cleanup` runs (the
 * server kills every process of the conversation's uid there), so a background process that kept
 * the output open cannot hold the call.
 */
export function runCommand(
	run: CommandRun,
	cleanup: () => Promise<void>,
): Promise<CommandResult> {
	const [command, ...args] = run.argv;
	if (command === undefined) throw new Error("an empty command line");
	return new Promise((resolve) => {
		let sent = 0;
		let cut = false;
		let timedOut = false;
		let exitCode: number | undefined;
		let finished = false;
		const child = spawn(command, args, {
			cwd: run.cwd,
			env: run.env,
			detached: true,
			stdio: [
				"ignore",
				"pipe",
				"pipe",
				run.script === undefined ? "ignore" : "pipe",
			],
		});
		const scriptIn = child.stdio[3] as Writable | null;
		if (scriptIn && run.script !== undefined) {
			// A command that ended before reading its script makes this fail; its exit says why.
			scriptIn.on("error", () => undefined);
			scriptIn.end(run.script);
		}
		// Piped above; the fourth descriptor only widens what the types know of them.
		const stdout = child.stdout as Readable;
		const stderr = child.stderr as Readable;
		const killGroup = () => {
			if (child.pid === undefined) return;
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				// The group is already gone.
			}
		};
		const onData = (chunk: Buffer) => {
			if (cut) return;
			const room = run.maxOutputBytes - sent;
			if (chunk.length > room) {
				cut = true;
				if (room > 0) run.onData(new Uint8Array(chunk.subarray(0, room)));
				sent = run.maxOutputBytes;
				killGroup();
				return;
			}
			sent += chunk.length;
			run.onData(new Uint8Array(chunk));
		};
		stdout.on("data", onData);
		stderr.on("data", onData);
		const timer = setTimeout(() => {
			timedOut = true;
			killGroup();
		}, run.timeoutMs);
		const onAbort = () => killGroup();
		run.signal.addEventListener("abort", onAbort, { once: true });
		if (run.signal.aborted) killGroup();

		const finish = () => {
			if (finished) return;
			finished = true;
			clearTimeout(drain);
			stdout.destroy();
			stderr.destroy();
			resolve({ code: exitCode ?? 137, cut, timedOut });
		};
		let drain: ReturnType<typeof setTimeout> | undefined;
		let closed = false;
		let cleaned = false;
		child.on("close", () => {
			closed = true;
			if (cleaned) finish();
		});
		const ended = (code: number) => {
			if (exitCode !== undefined) return;
			exitCode = code;
			clearTimeout(timer);
			run.signal.removeEventListener("abort", onAbort);
			killGroup();
			void cleanup()
				.catch(() => undefined)
				.then(() => {
					cleaned = true;
					if (closed) finish();
					else drain = setTimeout(finish, DRAIN_MS);
				});
		};
		child.on("exit", (code, signal) => ended(code ?? signalCode(signal)));
		child.on("error", () => ended(127));
	});
}
