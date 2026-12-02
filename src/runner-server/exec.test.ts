import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	COMMAND_ARGV,
	COMMAND_ENV_NAMES,
	commandEnv,
	runCommand,
} from "./exec.ts";

const dir = mkdtempSync(join(tmpdir(), "runner-exec-"));

async function run(
	command: string,
	options: {
		timeoutMs?: number;
		maxOutputBytes?: number;
		signal?: AbortSignal;
	} = {},
) {
	const chunks: Uint8Array[] = [];
	let cleaned = 0;
	const result = await runCommand(
		{
			argv: ["bash", "-c", command],
			cwd: dir,
			env: commandEnv(dir),
			timeoutMs: options.timeoutMs ?? 10_000,
			maxOutputBytes: options.maxOutputBytes ?? 1024 * 1024,
			signal: options.signal ?? new AbortController().signal,
			onData: (chunk) => chunks.push(chunk),
		},
		async () => {
			cleaned++;
		},
	);
	return {
		...result,
		output: Buffer.concat(chunks).toString(),
		bytes: chunks.reduce((sum, chunk) => sum + chunk.length, 0),
		cleaned,
	};
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

test("stdout and stderr stream together, and the exit code comes back", async () => {
	const result = await run("echo out; echo err >&2; exit 3");
	expect(result.output).toContain("out\n");
	expect(result.output).toContain("err\n");
	expect(result).toMatchObject({ code: 3, cut: false, timedOut: false });
	expect(result.cleaned).toBe(1);
});

test("a script reaches bash on fd 3, which its commands do not inherit, and keeps its exit code", async () => {
	const chunks: Uint8Array[] = [];
	const result = await runCommand(
		{
			argv: COMMAND_ARGV,
			script:
				"echo \"from fd 3: $0\"; { : <&3; } 2>/dev/null && echo fd3-open || echo fd3-closed; bash -c ': <&3' 2>/dev/null || echo child-closed; exit 7",
			cwd: dir,
			env: commandEnv(dir),
			timeoutMs: 10_000,
			maxOutputBytes: 1024 * 1024,
			signal: new AbortController().signal,
			onData: (chunk) => chunks.push(chunk),
		},
		async () => undefined,
	);
	expect(Buffer.concat(chunks).toString()).toBe(
		"from fd 3: bash\nfd3-closed\nchild-closed\n",
	);
	expect(result).toMatchObject({ code: 7, cut: false, timedOut: false });
	expect(COMMAND_ARGV.join(" ")).not.toContain("echo");
});

test("the environment is exactly the five names, whatever the server's own holds", async () => {
	process.env.RUNNER_TEST_SECRET = "do-not-pass";
	try {
		const result = await run("env");
		const names = result.output
			.split("\n")
			.filter(Boolean)
			.map((line) => line.slice(0, line.indexOf("=")))
			// bash sets these itself in every shell it starts.
			.filter((name) => !["PWD", "SHLVL", "_", "OLDPWD"].includes(name))
			.sort();
		expect(names).toEqual([...COMMAND_ENV_NAMES].sort());
		expect(result.output).not.toContain("do-not-pass");
		expect(commandEnv(dir)).toEqual({
			PATH: expect.any(String),
			HOME: dir,
			TMPDIR: join(dir, ".tmp"),
			LANG: "C.UTF-8",
			TERM: "dumb",
		});
	} finally {
		delete process.env.RUNNER_TEST_SECRET;
	}
});

test("output past the limit is cut at the limit and the command is killed", async () => {
	const started = Date.now();
	const result = await run("yes runner; sleep 30", { maxOutputBytes: 1000 });
	expect(result.bytes).toBe(1000);
	expect(result.cut).toBe(true);
	expect(result.code).toBe(137);
	expect(Date.now() - started).toBeLessThan(5_000);
});

test("at the timeout the whole process group is killed", async () => {
	const started = Date.now();
	const result = await run("sleep 30 & echo $!; wait", { timeoutMs: 300 });
	expect(result.timedOut).toBe(true);
	expect(result.code).toBe(137);
	expect(Date.now() - started).toBeLessThan(5_000);
	const child = Number(result.output.trim());
	expect(child).toBeGreaterThan(0);
	await Bun.sleep(50);
	expect(alive(child)).toBe(false);
});

test("an abort kills the command", async () => {
	const controller = new AbortController();
	setTimeout(() => controller.abort(), 200);
	const result = await run("sleep 30", { signal: controller.signal });
	expect(result.code).toBe(137);
	expect(result.timedOut).toBe(false);
});

test("a background process holding the output does not hold the call past its main process", async () => {
	const started = Date.now();
	// Job control puts the sleep in a group of its own, so killing the command's group misses it;
	// in the runner the cleanup after the main exit kills every process of the uid.
	const result = await run("set -m; sleep 30 & echo $!", {
		timeoutMs: 20_000,
	});
	const child = Number(result.output.trim());
	expect(child).toBeGreaterThan(0);
	process.kill(child, "SIGKILL");
	expect(result.code).toBe(0);
	expect(result.timedOut).toBe(false);
	expect(Date.now() - started).toBeLessThan(5_000);
});
