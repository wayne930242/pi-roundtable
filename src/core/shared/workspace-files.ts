import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import {
	basename,
	dirname,
	isAbsolute,
	relative,
	resolve,
	sep,
} from "node:path";

/**
 * Where a session's files live when they are not on the host's disk, such as the runner's
 * workspace: the core's file tools reach them through it, never through a host path.
 */
export interface WorkspaceFiles {
	/** `findWorkspaceFile` for a path in these files. */
	find(path: string): Promise<WorkspaceFile>;
	/** `readWorkspaceFile` for a file `find` found. */
	read(file: WorkspaceFile, maxBytes: number): Promise<Uint8Array>;
	/** Writes `data` to the absolute `path`, making its directory; refused outside the roots. */
	write(path: string, data: Uint8Array): Promise<void>;
}

/** Where a session may read files by path: its shared workspace and its scratch dir. */
export interface WorkspaceRoots {
	workspace: string;
	scratchDir?: string;
	/** Where the files are when they are not on the host's disk; absent for a host path. */
	files?: WorkspaceFiles;
}

/** A file refused by path; its message names the path and is safe to show the model. */
export class WorkspaceFileError extends Error {
	override name = "WorkspaceFileError";
}

/** A file found inside the roots, not read yet. */
export interface WorkspaceFile {
	/** The path as the caller gave it. */
	path: string;
	/** Where it resolves, symlinks followed. */
	realPath: string;
	/** Its base name, the default name it is sent under. */
	name: string;
	size: number;
	/** The files it was found in, which read it; absent for a file on the host's disk. */
	files?: WorkspaceFiles;
}

/** Whether `child` is `parent` or inside it, judged by the paths alone (resolve symlinks first). */
export function within(parent: string, child: string): boolean {
	const rel = relative(parent, child);
	return (
		rel === "" ||
		(rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
	);
}

async function realRoot(root: string): Promise<string | undefined> {
	return realpath(root).catch(() => undefined);
}

/**
 * Finds a regular file by path, relative paths against the workspace, and refuses one that does
 * not resolve inside the workspace or the scratch dir, so a symlink counts by its target. Roots
 * with `files` are looked up there alone.
 */
export async function findWorkspaceFile(
	path: string,
	roots: WorkspaceRoots,
): Promise<WorkspaceFile> {
	if (roots.files) return roots.files.find(path);
	const given = resolve(roots.workspace, path);
	let real: string;
	try {
		real = await realpath(given);
	} catch {
		throw new WorkspaceFileError(`${path} does not exist.`);
	}
	const allowed = await Promise.all(
		[roots.workspace, roots.scratchDir]
			.filter((root): root is string => root !== undefined)
			.map(realRoot),
	);
	if (!allowed.some((root) => root !== undefined && within(root, real)))
		throw new WorkspaceFileError(
			`${path} is outside the workspace${roots.scratchDir ? " and the scratch dir" : ""}; only files inside ${roots.scratchDir ? "them" : "it"} can be sent.`,
		);
	const info = await stat(real);
	if (!info.isFile()) throw new WorkspaceFileError(`${path} is not a file.`);
	return { path, realPath: real, name: basename(given), size: info.size };
}

/** Reads a file `findWorkspaceFile` found; a file that grew past `maxBytes` since is refused. */
export async function readWorkspaceFile(
	file: WorkspaceFile,
	maxBytes: number,
): Promise<Uint8Array> {
	if (file.files) return file.files.read(file, maxBytes);
	const data = new Uint8Array(await readFile(file.realPath));
	if (data.byteLength > maxBytes)
		throw new WorkspaceFileError(
			`${file.path} is ${data.byteLength} bytes, over the ${maxBytes} allowed.`,
		);
	return data;
}

/** Writes a new file at the absolute `path` in the roots' files, making its directory first. */
export async function writeWorkspaceFile(
	path: string,
	data: Uint8Array,
	roots: WorkspaceRoots,
): Promise<void> {
	if (roots.files) return roots.files.write(path, data);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, data);
}
