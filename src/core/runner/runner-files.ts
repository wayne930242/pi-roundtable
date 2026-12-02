import { posix } from "node:path";
import {
	type WorkspaceFile,
	WorkspaceFileError,
	type WorkspaceFiles,
} from "../shared/workspace-files.ts";
import { confinedPath } from "./protocol.ts";
import { RunnerError } from "./runner-port.ts";
import type { RunnerBinding } from "./runner-tools.ts";

/** What the model is told about a path the runner refused, by the runner's reason. */
function refusal(path: string, error: unknown): never {
	if (!(error instanceof RunnerError)) throw error;
	switch (error.code) {
		case "not-found":
			throw new WorkspaceFileError(`${path} does not exist.`);
		case "outside":
			throw new WorkspaceFileError(
				`${path} is outside the workspace; only files inside it can be sent.`,
			);
		case "not-a-file":
			throw new WorkspaceFileError(`${path} is not a file.`);
		case "too-large":
		case "denied":
			throw new WorkspaceFileError(`${path}: ${error.message}.`);
		default:
			throw new WorkspaceFileError(
				`${path} could not be read: ${error.message}.`,
			);
	}
}

/**
 * The conversation's files in the runner, for `attach_file`, `generate_image` and the other core
 * tools that take a path: a path resolves against the workspace and must stay inside it, through
 * symlinks too, which the runner follows and judges; nothing is read or written on the host.
 */
export function runnerWorkspaceFiles(binding: RunnerBinding): WorkspaceFiles {
	const { port, conversation, workspace, settings } = binding;
	const inside = (path: string): string => {
		const absolute = confinedPath(
			workspace,
			posix.resolve(workspace, path.replace(/^@/, "")),
		);
		if (absolute === undefined)
			throw new WorkspaceFileError(
				`${path} is outside the workspace; only files inside it can be sent.`,
			);
		return absolute;
	};
	const files: WorkspaceFiles = {
		find: async (path) => {
			const absolute = inside(path);
			const info = await port
				.stat(conversation, absolute)
				.catch((error: unknown) => refusal(path, error));
			if (
				info.kind !== "file" ||
				confinedPath(workspace, info.path) === undefined
			)
				refusal(
					path,
					new RunnerError(
						info.kind === "file" ? "outside" : "not-a-file",
						info.kind,
					),
				);
			const file: WorkspaceFile = {
				path,
				realPath: info.path,
				name: posix.basename(absolute),
				size: info.size,
				files,
			};
			return file;
		},
		read: async (file, maxBytes) => {
			const data = await port
				.read(
					conversation,
					file.realPath,
					Math.min(maxBytes, settings.maxFileBytes),
				)
				.catch((error: unknown) => refusal(file.path, error));
			if (data.byteLength > maxBytes)
				throw new WorkspaceFileError(
					`${file.path} is ${data.byteLength} bytes, over the ${maxBytes} allowed.`,
				);
			return new Uint8Array(data);
		},
		write: async (path, data) => {
			const absolute = inside(path);
			try {
				await port.mkdir(conversation, posix.dirname(absolute));
				await port.write(conversation, absolute, data, settings.maxFileBytes);
			} catch (error) {
				refusal(path, error);
			}
		},
	};
	return files;
}
