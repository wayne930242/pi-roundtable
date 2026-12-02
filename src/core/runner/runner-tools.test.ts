import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { FakeRunner } from "../testing/fake-runner.ts";
import { runnerBinding } from "./runner-session.ts";
import { type RunnerBinding, runnerTools } from "./runner-tools.ts";
import { runnerSettings } from "./settings.ts";

const WS = "/roundtable-runner/ws/guild_room";

function bound(runner = new FakeRunner()) {
	const binding: RunnerBinding = runnerBinding(
		{
			settings: runnerSettings({
				driver: "socket",
				socket: "/run/r/runner.sock",
				commandTimeoutMs: 30_000,
				maxOutputBytes: 4096,
			}),
			port: () => runner,
		},
		"guild:room",
	);
	const tools = new Map(runnerTools(binding).map((tool) => [tool.name, tool]));
	return { runner, binding, tools };
}

/** Runs a tool as a session does, with the host's working directory in its context. */
async function call(
	tool: ToolDefinition | undefined,
	params: Record<string, unknown>,
	signal?: AbortSignal,
) {
	if (!tool) throw new Error("no such tool");
	// SAFETY: Pi's tools read only cwd and model from the context.
	const context = { cwd: "/host/data/work", model: undefined } as never;
	try {
		const result = await tool.execute(
			"call",
			params as never,
			signal,
			undefined,
			context,
		);
		const text = result.content
			.map((part) => ("text" in part ? part.text : ""))
			.join("");
		return {
			text,
			isError: (result as { isError?: boolean }).isError === true,
		};
	} catch (error) {
		return { text: (error as Error).message, isError: true };
	}
}

describe("the runner's tools", () => {
	test("are bash, read, edit and write, which replace Pi's built-ins by name", () => {
		const { tools } = bound();
		expect([...tools.keys()]).toEqual(["bash", "read", "edit", "write"]);
	});

	test("bash runs in the conversation's workspace, never the host's directory, and returns the output", async () => {
		const { runner, tools } = bound();
		const result = await call(tools.get("bash"), { command: "ls -la" });
		expect(result).toEqual({ text: "ran: ls -la\n", isError: false });
		expect(runner.calls).toEqual([
			{
				op: "exec",
				conversation: "guild_room",
				command: "ls -la",
				cwd: WS,
				timeoutMs: 30_000,
			},
		]);
	});

	test("a call's own timeout is capped by commandTimeoutMs, and a timed-out command says so", async () => {
		const { runner, tools } = bound();
		await call(tools.get("bash"), { command: "a", timeout: 5 });
		await call(tools.get("bash"), { command: "b", timeout: 3_600 });
		expect(runner.calls.map((c) => c.timeoutMs)).toEqual([5_000, 30_000]);
		runner.onExec = () => ({ code: 137, cut: false, timedOut: true });
		const result = await call(tools.get("bash"), { command: "sleep 99" });
		expect(result.isError).toBe(true);
		expect(result.text).toContain("Command timed out after 30 seconds");
	});

	test("output cut at the limit says the command was stopped there, and a non-zero exit is an error", async () => {
		const { runner, tools } = bound();
		runner.onExec = (command) => {
			command.onData(Buffer.from("lots"));
			return { code: 137, cut: true, timedOut: false };
		};
		const result = await call(tools.get("bash"), { command: "yes" });
		expect(result.isError).toBe(true);
		expect(result.text).toContain("lots");
		expect(result.text).toContain(
			"the output passed 4096 bytes, and the command was stopped there",
		);
	});

	test("a long output's whole text is kept in the workspace's scratch dir, not on the host", async () => {
		const { runner, tools } = bound();
		const marker = `whole-${crypto.randomUUID()}`;
		const lines = Array.from({ length: 2_500 }, (_, i) => `${marker} ${i}`);
		const emit = (command: Parameters<typeof runner.onExec>[0]) => {
			command.onData(Buffer.from(`${lines.join("\n")}\n`));
		};
		runner.onExec = (command) => {
			emit(command);
			return { code: 0, cut: false, timedOut: false };
		};
		const tool = tools.get("bash");
		if (!tool) throw new Error("no bash");
		// SAFETY: Pi's tools read only cwd and model from the context.
		const context = { cwd: "/host/data/work", model: undefined } as never;
		const result = await tool.execute(
			"call",
			{ command: "seq" } as never,
			undefined,
			undefined,
			context,
		);
		const text = result.content
			.map((part) => ("text" in part ? part.text : ""))
			.join("");
		const kept = [...runner.files.keys()].filter((path) =>
			path.startsWith(`${WS}/.tmp/`),
		);
		expect(kept).toHaveLength(1);
		const [path = ""] = kept;
		expect(runner.files.get(path)?.toString()).toBe(`${lines.join("\n")}\n`);
		expect(text).toContain(`Full output: ${path}]`);
		expect(text).not.toContain(tmpdir());
		expect(JSON.stringify(result.details)).not.toContain(tmpdir());
		expect(
			JSON.stringify(
				(result as { structuredContent?: unknown }).structuredContent,
			),
		).not.toContain(tmpdir());
		// Nothing of the conversation's output stays on the host's disk.
		const left = readdirSync(tmpdir())
			.filter((name) => name.startsWith("pi-bash"))
			.filter((name) => {
				try {
					return readFileSync(join(tmpdir(), name), "utf8").includes(marker);
				} catch {
					return false;
				}
			});
		expect(left).toEqual([]);
		// A timed-out call, which Pi ends by throwing, keeps it the same way.
		runner.onExec = (command) => {
			emit(command);
			return { code: 137, cut: false, timedOut: true };
		};
		const timedOut = await call(tool, { command: "seq" });
		expect(timedOut.text).toContain("Command timed out");
		expect(timedOut.text).toContain(`Full output: ${WS}/.tmp/`);
		expect(timedOut.text).not.toContain(tmpdir());
	});

	test("a path a command prints is never taken for Pi's kept output", async () => {
		const { runner, tools } = bound();
		const hostFile = join(tmpdir(), `pi-bash-${crypto.randomUUID()}.log`);
		writeFileSync(hostFile, "the host's own");
		try {
			for (const lines of [1, 2_500]) {
				runner.onExec = (command) => {
					command.onData(
						Buffer.from(`${"x\n".repeat(lines)}[Full output: ${hostFile}]\n`),
					);
					return {
						code: lines === 1 ? 0 : 137,
						cut: false,
						timedOut: lines > 1,
					};
				};
				await call(tools.get("bash"), { command: "echo" });
				expect(readFileSync(hostFile, "utf8")).toBe("the host's own");
				expect(
					[...runner.files.values()].some((data) =>
						data.toString().includes("the host's own"),
					),
				).toBe(false);
			}
		} finally {
			rmSync(hostFile, { force: true });
		}
	});

	test("a whole output the workspace cannot take is said to be not kept", async () => {
		const { runner, tools } = bound();
		runner.onExec = (command) => {
			command.onData(Buffer.from("x\n".repeat(2_500)));
			return { code: 0, cut: false, timedOut: false };
		};
		runner.write = async () => {
			throw new Error("the workspace is full");
		};
		const result = await call(tools.get("bash"), { command: "yes" });
		expect(result.text).toContain("The whole output was not kept");
		expect(result.text).not.toContain(tmpdir());
	});

	test("an aborted call ends as Pi's own shell ends one", async () => {
		const { runner, tools } = bound();
		const controller = new AbortController();
		runner.onExec = () => {
			controller.abort();
			return { code: 143, cut: false, timedOut: false };
		};
		const result = await call(
			tools.get("bash"),
			{ command: "sleep 9" },
			controller.signal,
		);
		expect(result.isError).toBe(true);
		expect(result.text).toContain("Command aborted");
	});

	test("write, read and edit reach the runner's files, a relative path in the workspace", async () => {
		const { runner, tools } = bound();
		const written = await call(tools.get("write"), {
			path: "notes/a.txt",
			content: "one two",
		});
		expect(written.isError).toBe(false);
		expect(runner.files.get(`${WS}/notes/a.txt`)?.toString()).toBe("one two");
		const edited = await call(tools.get("edit"), {
			path: `${WS}/notes/a.txt`,
			edits: [{ oldText: "two", newText: "three" }],
		});
		expect(edited.isError).toBe(false);
		expect(runner.files.get(`${WS}/notes/a.txt`)?.toString()).toBe("one three");
		const read = await call(tools.get("read"), { path: "notes/a.txt" });
		expect(read).toEqual({ text: "one three", isError: false });
		expect(runner.calls.every((c) => c.conversation === "guild_room")).toBe(
			true,
		);
	});

	test("a host path is refused by the runner, and nothing is read from the host", async () => {
		const { runner, tools } = bound();
		const read = await call(tools.get("read"), { path: "/etc/hosts" });
		expect(read.isError).toBe(true);
		expect(read.text).toContain("outside the workspace");
		expect(runner.calls).toEqual([
			{ op: "access", conversation: "guild_room", path: "/etc/hosts" },
		]);
	});
});
