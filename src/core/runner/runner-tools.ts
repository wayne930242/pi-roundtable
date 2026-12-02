import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, posix } from "node:path";
import {
	type BashOperations,
	createBashToolDefinition,
	createEditToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	type EditOperations,
	type ReadOperations,
	type ToolDefinition,
	type WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { ConfigError } from "../domain/errors.ts";
import { confinedPath } from "./protocol.ts";
import { RunnerError, type RunnerPort } from "./runner-port.ts";
import type { RunnerSettings, RunnerWorkspace } from "./settings.ts";

/**
 * Pi's built-in tools the runner does not run: they would read the bot's own disk, or run its own
 * shell. A session the runner serves registers none of them, and a selection naming one is
 * refused, so it fails before the turn rather than quietly losing the tool.
 */
export const HOST_ONLY_TOOLS: readonly string[] = Object.freeze([
	"grep",
	"find",
	"ls",
	"powershell",
]);

/** Refuses names among `HOST_ONLY_TOOLS` in the selection of a session the runner serves. */
export function refuseHostOnlyTools(
	names: Iterable<string>,
	where: string,
): void {
	const found = [...new Set(names)].filter((name) =>
		HOST_ONLY_TOOLS.includes(name),
	);
	if (found.length > 0)
		throw new ConfigError(
			`${where} names ${found.join(", ")}, which would run on the bot's own machine: in a conversation the runner (config runner) serves, only Pi's bash, read, edit and write run, in the runner. Take ${found.join(", ")} out of the selection; bash runs grep, find and ls in the runner.`,
		);
}

/** One conversation's place in the runner, with the runner that serves it and the host's limits. */
export interface RunnerBinding extends RunnerWorkspace {
	port: RunnerPort;
	settings: Pick<
		RunnerSettings,
		| "commandTimeoutMs"
		| "maxOutputBytes"
		| "maxFileBytes"
		| "keepDays"
		| "minTier"
	>;
}

/**
 * Pi's bash operations against the runner: the command runs in the conversation's workspace, for
 * at most the tool call's own timeout and never longer than `commandTimeoutMs`, with its output
 * cut at `maxOutputBytes`. Whatever it started ends with it. A timeout and an abort end the call
 * as Pi's own shell ends it.
 */
export function runnerBashOperations(binding: RunnerBinding): BashOperations {
	const { port, conversation, workspace, settings } = binding;
	return {
		exec: async (command, cwd, { onData, signal, timeout }) => {
			const limit = settings.commandTimeoutMs;
			const asked =
				timeout !== undefined && Number.isFinite(timeout) && timeout > 0
					? Math.round(timeout * 1000)
					: limit;
			const timeoutMs = Math.max(1, Math.min(asked, limit));
			let exit: Awaited<ReturnType<RunnerPort["exec"]>>;
			try {
				exit = await port.exec({
					conversation,
					command,
					cwd: confinedPath(workspace, cwd) ?? workspace,
					timeoutMs,
					maxOutputBytes: settings.maxOutputBytes,
					onData,
					...(signal ? { signal } : {}),
				});
			} catch (error) {
				if (
					signal?.aborted ||
					(error instanceof RunnerError && error.code === "aborted")
				)
					throw new Error("aborted");
				throw error;
			}
			if (signal?.aborted) throw new Error("aborted");
			if (exit.timedOut)
				throw new Error(`timeout:${Math.max(1, Math.round(timeoutMs / 1000))}`);
			if (exit.cut)
				onData(
					Buffer.from(
						`\n[the output passed ${settings.maxOutputBytes} bytes, and the command was stopped there]\n`,
					),
				);
			return { exitCode: exit.code };
		},
	};
}

/** Pi's read operations against the runner, each file at most `maxFileBytes`. */
export function runnerReadOperations(binding: RunnerBinding): ReadOperations {
	const { port, conversation, settings } = binding;
	return {
		readFile: (path) => port.read(conversation, path, settings.maxFileBytes),
		access: (path) => port.access(conversation, path, "r"),
		detectImageMimeType: (path) => port.detectImage(conversation, path),
	};
}

/** Pi's write operations against the runner. */
export function runnerWriteOperations(binding: RunnerBinding): WriteOperations {
	const { port, conversation, settings } = binding;
	return {
		writeFile: (path, content) =>
			port.write(
				conversation,
				path,
				Buffer.from(content, "utf8"),
				settings.maxFileBytes,
			),
		mkdir: (dir) => port.mkdir(conversation, dir),
	};
}

/** Pi's edit operations against the runner. */
export function runnerEditOperations(binding: RunnerBinding): EditOperations {
	const { port, conversation, settings } = binding;
	return {
		readFile: (path) => port.read(conversation, path, settings.maxFileBytes),
		writeFile: (path, content) =>
			port.write(
				conversation,
				path,
				Buffer.from(content, "utf8"),
				settings.maxFileBytes,
			),
		access: (path) => port.access(conversation, path, "rw"),
	};
}

/**
 * The extension context with `cwd` at the workspace: Pi's tools resolve paths against the
 * context's directory before their own, and the session's is the host's.
 */
function inWorkspace<T extends object>(context: T, workspace: string): T {
	return new Proxy(context, {
		get: (target, key) => {
			if (key === "cwd") return workspace;
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** A definition whose calls see the workspace as their working directory. */
function workingIn(
	definition: ToolDefinition,
	workspace: string,
): ToolDefinition {
	return {
		...definition,
		execute: (id, params, signal, onUpdate, context) =>
			definition.execute(
				id,
				params,
				signal,
				onUpdate,
				context === undefined ? context : inWorkspace(context, workspace),
			),
	};
}

/** A copy of `value` without its `key`, or with it set to `to`; anything but an object as it is. */
function withField<T>(value: T, key: string, to: string | undefined): T {
	if (typeof value !== "object" || value === null || !(key in value))
		return value;
	const { [key]: _old, ...rest } = value as Record<string, unknown>;
	// SAFETY: the same object but for one optional string field, which stays a string when kept.
	return (to === undefined ? rest : { ...rest, [key]: to }) as T;
}

/**
 * The file Pi's bash says, in a result's or an update's details, it kept a long output's whole
 * text in: only a `pi-bash-*.log` directly in the host's temp directory. Never read from the
 * output's text, which the command writes and could name any file.
 */
function keptOutputPath(details: unknown): string | undefined {
	if (typeof details !== "object" || details === null) return undefined;
	const path = (details as { fullOutputPath?: unknown }).fullOutputPath;
	if (typeof path !== "string") return undefined;
	const name = basename(path);
	return /^pi-bash-[\w-]+\.log$/.test(name) && path === join(tmpdir(), name)
		? path
		: undefined;
}

/**
 * Pi keeps the whole text of an output too long to show in a file on the host, which no tool of a
 * runner session reaches, and names it to the model: the file is moved into the workspace's
 * scratch dir under its own name, and the call names that path instead; when the workspace cannot
 * take it, the call says the whole output was not kept. Nothing of it stays on the host.
 */
function keepingWholeOutput(
	definition: ToolDefinition,
	binding: RunnerBinding,
): ToolDefinition {
	const { port, conversation, scratchDir, settings } = binding;
	const keep = async (hostPath: string): Promise<string | undefined> => {
		try {
			const target = posix.join(scratchDir, basename(hostPath));
			const data = await readFile(hostPath);
			await port.write(conversation, target, data, settings.maxFileBytes);
			return target;
		} catch {
			return undefined;
		} finally {
			await rm(hostPath, { force: true }).catch(() => undefined);
		}
	};
	const rewrite = (text: string, hostPath: string, kept?: string) =>
		kept === undefined
			? text
					.replaceAll(
						`Full output: ${hostPath}`,
						"The whole output was not kept",
					)
					.replaceAll(hostPath, "(not kept)")
			: text.replaceAll(hostPath, kept);
	return {
		...definition,
		execute: async (id, params, signal, onUpdate, context) => {
			// Pi names the file in every update once the output is long, and in the result.
			let hostPath: string | undefined;
			const seen = (details: unknown) => {
				hostPath = keptOutputPath(details) ?? hostPath;
			};
			let result: Awaited<ReturnType<ToolDefinition["execute"]>>;
			try {
				result = await definition.execute(
					id,
					params,
					signal,
					(update) => {
						seen(update.details);
						onUpdate?.({
							...update,
							details: withField(update.details, "fullOutputPath", undefined),
						});
					},
					context,
				);
			} catch (error) {
				const path = hostPath;
				if (error instanceof Error && path !== undefined)
					error.message = rewrite(error.message, path, await keep(path));
				throw error;
			}
			seen(result.details);
			const path = hostPath;
			if (path === undefined) return result;
			const kept = await keep(path);
			const structured = result.structuredContent;
			return {
				...result,
				content: result.content.map((part) =>
					part.type === "text"
						? { ...part, text: rewrite(part.text, path, kept) }
						: part,
				),
				details: withField(result.details, "fullOutputPath", kept),
				...(structured === undefined
					? {}
					: {
							structuredContent: withField(
								structured,
								"full_output_path",
								kept,
							),
						}),
			};
		},
	};
}

/**
 * `bash`, `read`, `edit` and `write` as Pi defines them, run in the runner: they replace Pi's
 * built-ins of the same names, so no call of a session the runner serves reaches the host's shell
 * or files.
 */
export function runnerTools(binding: RunnerBinding): ToolDefinition[] {
	const { workspace } = binding;
	// SAFETY: Pi's definitions are ToolDefinitions typed by their own parameter schemas, which a session takes as any custom tool.
	const definitions = [
		createBashToolDefinition(workspace, {
			operations: runnerBashOperations(binding),
			// The runner's commands get none of the session's variables.
			exposeSessionEnvironment: false,
		}),
		createReadToolDefinition(workspace, {
			operations: runnerReadOperations(binding),
		}),
		createEditToolDefinition(workspace, {
			operations: runnerEditOperations(binding),
		}),
		createWriteToolDefinition(workspace, {
			operations: runnerWriteOperations(binding),
		}),
	] as unknown as ToolDefinition[];
	return definitions.map((definition) =>
		workingIn(
			definition.name === "bash"
				? keepingWholeOutput(definition, binding)
				: definition,
			workspace,
		),
	);
}
