import {
	access,
	constants,
	lstat,
	mkdir,
	open,
	readFile,
	realpath,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";
import {
	confinedPath,
	type RunnerErrorCode,
	type RunnerStat,
} from "../core/runner/protocol.ts";

/**
 * The file helper: one file operation, run as the conversation's uid (the server starts it under
 * `setpriv`), so the kernel enforces what it may touch. The path checks here keep a symlink from
 * leading a workspace operation elsewhere; they are policy, not the boundary.
 *
 * Run as a script it reads one JSON request on stdin and writes one JSON reply on stdout.
 */
export type FileOpRequest = { dir: string; path: string } & (
	| { op: "read"; maxBytes: number }
	| { op: "write"; data: string; maxBytes: number }
	| { op: "mkdir" }
	| { op: "access"; mode: "r" | "rw" }
	| { op: "stat" }
	| { op: "detect-image" }
);

export type FileOpReply =
	| { ok: true; result: unknown }
	| { ok: false; code: RunnerErrorCode; message: string };

class Refusal extends Error {
	constructor(
		readonly code: RunnerErrorCode,
		message: string,
	) {
		super(message);
	}
}

const outside = (path: string) =>
	new Refusal("outside", `${path} is outside the workspace`);

/** Where `path` resolves, refused unless it stays inside `dir`. */
async function realInside(dir: string, path: string): Promise<string> {
	const real = await realpath(path);
	if (confinedPath(dir, real) === undefined) throw outside(path);
	return real;
}

/** The nearest existing ancestor of `path` (or itself), checked to resolve inside `dir`. */
async function existingAncestorInside(
	dir: string,
	path: string,
): Promise<void> {
	let at = path;
	for (;;) {
		try {
			await lstat(at);
			await realInside(dir, at);
			return;
		} catch (error) {
			if (error instanceof Refusal) throw error;
			const up = dirname(at);
			if (up === at) throw outside(path);
			at = up;
		}
	}
}

const MAGIC: [string, (head: Buffer) => boolean][] = [
	[
		"image/png",
		(h) =>
			h
				.subarray(0, 8)
				.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
	],
	["image/jpeg", (h) => h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff],
	["image/gif", (h) => h.subarray(0, 4).toString("latin1") === "GIF8"],
	[
		"image/webp",
		(h) =>
			h.subarray(0, 4).toString("latin1") === "RIFF" &&
			h.subarray(8, 12).toString("latin1") === "WEBP",
	],
];

async function head(path: string): Promise<Buffer> {
	const handle = await open(path, "r");
	try {
		const buffer = Buffer.alloc(16);
		const { bytesRead } = await handle.read(buffer, 0, 16, 0);
		return buffer.subarray(0, bytesRead);
	} finally {
		await handle.close();
	}
}

async function regularFile(real: string, path: string): Promise<number> {
	const info = await stat(real);
	if (!info.isFile()) throw new Refusal("not-a-file", `${path} is not a file`);
	return info.size;
}

async function run(request: FileOpRequest): Promise<unknown> {
	const dir = await realpath(request.dir);
	const path = confinedPath(request.dir, request.path);
	if (path === undefined) throw outside(request.path);
	switch (request.op) {
		case "read": {
			const real = await realInside(dir, path);
			const tooLarge = () =>
				new Refusal("too-large", `${path} is over ${request.maxBytes} bytes`);
			if ((await regularFile(real, path)) > request.maxBytes) throw tooLarge();
			const data = await readFile(real);
			if (data.length > request.maxBytes) throw tooLarge();
			return { data: data.toString("base64") };
		}
		case "write": {
			const data = Buffer.from(request.data, "base64");
			if (data.length > request.maxBytes)
				throw new Refusal(
					"too-large",
					`the content is over ${request.maxBytes} bytes`,
				);
			const exists = await lstat(path).then(
				() => true,
				() => false,
			);
			await realInside(dir, exists ? path : dirname(path));
			await writeFile(path, data);
			return {};
		}
		case "mkdir":
			await existingAncestorInside(dir, path);
			await mkdir(path, { recursive: true });
			return {};
		case "access":
			await access(
				await realInside(dir, path),
				request.mode === "rw"
					? constants.R_OK | constants.W_OK
					: constants.R_OK,
			);
			return {};
		case "stat": {
			const real = await realInside(dir, path);
			const info = await stat(real);
			const result: RunnerStat = {
				kind: info.isFile()
					? "file"
					: info.isDirectory()
						? "directory"
						: "other",
				size: info.size,
				mtimeMs: info.mtimeMs,
				path: real,
			};
			return result;
		}
		case "detect-image": {
			const real = await realInside(dir, path);
			await regularFile(real, path);
			const bytes = await head(real);
			return {
				mimeType: MAGIC.find(([, matches]) => matches(bytes))?.[0] ?? null,
			};
		}
	}
}

const CODES: Record<string, RunnerErrorCode> = {
	ENOENT: "not-found",
	ENOTDIR: "not-found",
	EACCES: "denied",
	EPERM: "denied",
	EISDIR: "not-a-file",
	ELOOP: "outside",
};

/** Runs one request; every failure comes back as a reply, never thrown. */
export async function fileOp(request: FileOpRequest): Promise<FileOpReply> {
	try {
		return { ok: true, result: await run(request) };
	} catch (error) {
		if (error instanceof Refusal)
			return { ok: false, code: error.code, message: error.message };
		const code = (error as NodeJS.ErrnoException).code ?? "";
		return {
			ok: false,
			code: CODES[code] ?? "failed",
			message: `${request.op} ${request.path}: ${code || "failed"}`,
		};
	}
}

if (import.meta.main) {
	const request = JSON.parse(await Bun.stdin.text()) as FileOpRequest;
	process.stdout.write(JSON.stringify(await fileOp(request)));
}
