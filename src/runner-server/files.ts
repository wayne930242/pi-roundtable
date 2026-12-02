import { spawn } from "node:child_process";
import { join } from "node:path";
import { MAX_FRAME_BYTES } from "../core/runner/protocol.ts";
import { COMMAND_PATH } from "./exec.ts";
import type { FileOpReply, FileOpRequest } from "./file-helper.ts";
import type { RunnerHost } from "./host.ts";

/**
 * The helper's argv when the server runs from its source, as it does in the image. Bun reads no
 * config and no env file beyond what this names: the conversation could plant a `bunfig.toml`
 * whose preload, or a `.env`, would otherwise run or steer code as its uid.
 */
export const DEFAULT_HELPER = [
	process.execPath,
	"--no-env-file",
	"--config=/dev/null",
	join(import.meta.dir, "file-helper.ts"),
] as const;

/** A file operation that has not answered by then is killed. */
const HELPER_TIMEOUT_MS = 60_000;

const failed = (message: string): FileOpReply => ({
	ok: false,
	code: "failed",
	message,
});

/**
 * Runs one file operation in the helper, as `uid`, with no environment but what Bun needs to start.
 * It starts in `/` with `HOME` at `/`, which the uid cannot write, so nothing of the conversation's
 * directory is picked up as configuration; the paths it gets are absolute.
 */
export function runFileOp(
	host: RunnerHost,
	uid: number,
	request: FileOpRequest,
	helper: readonly string[] = DEFAULT_HELPER,
): Promise<FileOpReply> {
	const [command, ...args] = host.asUser(uid, helper);
	if (command === undefined) return Promise.resolve(failed("no file helper"));
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			cwd: "/",
			env: {
				PATH: COMMAND_PATH,
				HOME: "/",
				LANG: "C.UTF-8",
				// The helper runs on a read-only image; Bun need not cache its transpilation.
				BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
			},
			stdio: ["pipe", "pipe", "ignore"],
		});
		const chunks: Buffer[] = [];
		let size = 0;
		let settled = false;
		const settle = (reply: FileOpReply) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(reply);
		};
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			settle(failed(`${request.op} ${request.path} took too long`));
		}, HELPER_TIMEOUT_MS);
		child.stdout.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_FRAME_BYTES) {
				child.kill("SIGKILL");
				settle(failed(`${request.op} ${request.path} answered too much`));
				return;
			}
			chunks.push(chunk);
		});
		child.on("error", (error) => settle(failed(error.message)));
		child.on("close", (code) => {
			try {
				const reply = JSON.parse(
					Buffer.concat(chunks).toString(),
				) as FileOpReply;
				if (typeof reply?.ok === "boolean") return settle(reply);
			} catch {
				// Reported below.
			}
			settle(
				failed(`${request.op} ${request.path} failed (helper exit ${code})`),
			);
		});
		child.stdin.on("error", () => undefined);
		child.stdin.end(JSON.stringify(request));
	});
}
