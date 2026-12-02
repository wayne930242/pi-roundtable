import { posix } from "node:path";
import {
	confinedPath,
	RUNNER_WORKSPACES,
	type RunnerStat,
	workspaceDirOf,
} from "../runner/protocol.ts";
import {
	type RunnerCommand,
	RunnerError,
	type RunnerExit,
	type RunnerPort,
} from "../runner/runner-port.ts";

/** One call the fake runner got, by its protocol type. */
export interface FakeRunnerCall {
	op: string;
	conversation?: string;
	path?: string;
	command?: string;
	cwd?: string;
	timeoutMs?: number;
}

/**
 * A runner in memory, for tests of the host's side: files by absolute path, symlinks it follows
 * as the runner does (one leading outside the conversation's workspace is refused), and commands
 * answered by `onExec` (by default, their text echoed back). Every call is recorded in `calls`.
 */
export class FakeRunner implements RunnerPort {
	readonly calls: FakeRunnerCall[] = [];
	readonly files = new Map<string, Buffer>();
	readonly links = new Map<string, string>();
	onExec: (command: RunnerCommand) => RunnerExit | Promise<RunnerExit> = (
		command,
	) => {
		command.onData(Buffer.from(`ran: ${command.command}\n`));
		return { code: 0, cut: false, timedOut: false };
	};

	constructor(readonly root: string = RUNNER_WORKSPACES) {}

	/** The path inside the conversation's workspace, symlinks followed; refused as the runner refuses. */
	#resolve(conversation: string, path: string): string {
		const dir = workspaceDirOf(conversation, this.root);
		const inside = confinedPath(dir, path);
		if (inside === undefined)
			throw new RunnerError("outside", `${path} is outside the workspace`);
		const target = this.links.get(inside);
		if (target === undefined) return inside;
		const real = posix.resolve(posix.dirname(inside), target);
		if (confinedPath(dir, real) === undefined)
			throw new RunnerError("outside", `${path} is outside the workspace`);
		return real;
	}

	#file(conversation: string, path: string): { real: string; data: Buffer } {
		const real = this.#resolve(conversation, path);
		const data = this.files.get(real);
		if (data === undefined)
			throw new RunnerError("not-found", `read ${path}: ENOENT`);
		return { real, data };
	}

	async exec(command: RunnerCommand): Promise<RunnerExit> {
		this.calls.push({
			op: "exec",
			conversation: command.conversation,
			command: command.command,
			cwd: command.cwd,
			timeoutMs: command.timeoutMs,
		});
		return this.onExec(command);
	}

	async read(conversation: string, path: string, maxBytes: number) {
		this.calls.push({ op: "read", conversation, path });
		const { data } = this.#file(conversation, path);
		if (data.byteLength > maxBytes)
			throw new RunnerError("too-large", `${path} is over ${maxBytes} bytes`);
		return data;
	}

	async write(
		conversation: string,
		path: string,
		data: Uint8Array,
		maxBytes: number,
	) {
		this.calls.push({ op: "write", conversation, path });
		if (data.byteLength > maxBytes)
			throw new RunnerError(
				"too-large",
				`the content is over ${maxBytes} bytes`,
			);
		this.files.set(this.#resolve(conversation, path), Buffer.from(data));
	}

	async mkdir(conversation: string, path: string) {
		this.calls.push({ op: "mkdir", conversation, path });
		this.#resolve(conversation, path);
	}

	async access(conversation: string, path: string) {
		this.calls.push({ op: "access", conversation, path });
		this.#file(conversation, path);
	}

	async stat(conversation: string, path: string): Promise<RunnerStat> {
		this.calls.push({ op: "stat", conversation, path });
		const real = this.#resolve(conversation, path);
		const data = this.files.get(real);
		if (data !== undefined)
			return { kind: "file", size: data.byteLength, mtimeMs: 0, path: real };
		const prefix = `${real}/`;
		if ([...this.files.keys()].some((file) => file.startsWith(prefix)))
			return { kind: "directory", size: 0, mtimeMs: 0, path: real };
		throw new RunnerError("not-found", `stat ${path}: ENOENT`);
	}

	async detectImage(conversation: string, path: string) {
		this.calls.push({ op: "detect-image", conversation, path });
		const { data } = this.#file(conversation, path);
		return data[0] === 0x89 && data[1] === 0x50 ? "image/png" : null;
	}

	async removeWorkspace(conversation: string) {
		this.calls.push({ op: "remove-workspace", conversation });
		const prefix = `${workspaceDirOf(conversation, this.root)}/`;
		const owned = [...this.files.keys()].filter((file) =>
			file.startsWith(prefix),
		);
		for (const file of owned) this.files.delete(file);
		return owned.length > 0;
	}

	async sweep(keepDays: number) {
		this.calls.push({ op: `sweep ${keepDays}` });
		return [];
	}

	async ping() {
		this.calls.push({ op: "ping" });
		return { version: 1, uptimeMs: 0 };
	}
}
