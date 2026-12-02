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
import { confinedPath } from "./protocol.ts";
import { RunnerError, type RunnerPort } from "./runner-port.ts";
import type { RunnerSettings, RunnerWorkspace } from "./settings.ts";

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
	return definitions.map((definition) => workingIn(definition, workspace));
}
