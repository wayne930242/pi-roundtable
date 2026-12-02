import { isAbsolute, posix } from "node:path";

/**
 * The runner protocol, version 1: what the host's runner client and the runner server inside its
 * container say to each other. It imports nothing else of the core, because the runner image
 * copies this file beside the server and runs it with no installed packages.
 *
 * Frames are newline-delimited JSON objects of at most `MAX_FRAME_BYTES` each; bytes travel as
 * base64. The client's first frame is `hello`; the server answers `welcome` or an `error` without
 * an id and closes. Every request after it carries an `id` the client picks, unique among its
 * requests in flight; the server answers `ok` with a result or `error`, except `exec`, which
 * streams `data` frames and ends with `exit` (or `error`). `abort { id }` stops a request: a
 * queued one ends with `error` code `aborted`, a running command is killed and ends with `exit`.
 */
export const RUNNER_PROTOCOL_VERSION = 1;

/** The largest frame either side sends or accepts, newline excluded. */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** Where the runner keeps the conversations' workspaces, inside its container. */
export const RUNNER_WORKSPACES = "/roundtable-runner/ws";
/** The runner server's socket directory and socket, inside its container. */
export const RUNNER_SOCKET_DIR = "/run/roundtable-runner";
export const RUNNER_SOCKET = `${RUNNER_SOCKET_DIR}/runner.sock`;
/** The per-boot token's file name, beside the socket. */
export const RUNNER_TOKEN_FILE = "token";

const MIB = 1024 * 1024;

/** The limits a host uses unless its configuration says otherwise. */
export const RUNNER_DEFAULTS = {
	commandTimeoutMs: 120_000,
	maxOutputBytes: MIB,
	maxFileBytes: 10 * MIB,
	keepDays: 30,
} as const;

/** The most a request may ask for; the server refuses a request over them. */
export const RUNNER_CEILINGS = {
	commandTimeoutMs: 900_000,
	maxOutputBytes: 8 * MIB,
	maxFileBytes: 11 * MIB,
} as const;

/** A protocol violation; the stream it came from is no longer usable. */
export class FrameError extends Error {
	override name = "FrameError";
}

export type AccessMode = "r" | "rw";

export type RunnerRequest =
	| {
			type: "exec";
			id: number;
			conversation: string;
			command: string;
			/** An absolute path inside the conversation's workspace. */
			cwd: string;
			timeoutMs: number;
			maxOutputBytes: number;
	  }
	| {
			type: "read";
			id: number;
			conversation: string;
			path: string;
			maxBytes: number;
	  }
	| {
			type: "write";
			id: number;
			conversation: string;
			path: string;
			/** The file's bytes, base64. */
			data: string;
			maxBytes: number;
	  }
	| { type: "mkdir"; id: number; conversation: string; path: string }
	| {
			type: "access";
			id: number;
			conversation: string;
			path: string;
			mode: AccessMode;
	  }
	| { type: "stat"; id: number; conversation: string; path: string }
	| { type: "detect-image"; id: number; conversation: string; path: string }
	| { type: "remove-workspace"; id: number; conversation: string }
	| { type: "sweep"; id: number; keepDays: number }
	| { type: "ping"; id: number };

export type ClientFrame =
	| { type: "hello"; version: number; token?: string }
	| { type: "abort"; id: number }
	| RunnerRequest;

/** A file's facts; `path` is where it resolves, symlinks followed, always inside the workspace. */
export interface RunnerStat {
	kind: "file" | "directory" | "other";
	size: number;
	mtimeMs: number;
	path: string;
}

/** The `ok` result of each request type; `exec` ends with `exit` instead. */
export interface RunnerResults {
	read: { data: string };
	write: Record<string, never>;
	mkdir: Record<string, never>;
	access: Record<string, never>;
	stat: RunnerStat;
	"detect-image": { mimeType: string | null };
	"remove-workspace": { removed: boolean };
	sweep: { removed: string[] };
	ping: { version: number; uptimeMs: number };
}

export const RUNNER_ERROR_CODES = [
	/** A frame the server cannot use; for a hello, the stream closes. */
	"bad-frame",
	/** The hello's version is not the server's. */
	"version",
	/** The hello's token is missing or wrong. */
	"auth",
	"not-found",
	/** The path is outside the conversation's workspace, lexically or through a symlink. */
	"outside",
	"too-large",
	"not-a-file",
	"denied",
	"aborted",
	"failed",
] as const;
export type RunnerErrorCode = (typeof RUNNER_ERROR_CODES)[number];

export type ServerFrame =
	| { type: "welcome"; version: number }
	| { type: "ok"; id: number; result: unknown }
	| { type: "error"; id?: number; code: RunnerErrorCode; message: string }
	| { type: "data"; id: number; data: string }
	| {
			type: "exit";
			id: number;
			/** The exit code, 128 + the signal's number for a killed command. */
			code: number;
			/** The output passed `maxOutputBytes`; the command was killed there. */
			cut: boolean;
			timedOut: boolean;
	  };

/** One frame as a line; refuses a frame over the limit. */
export function encodeFrame(frame: object, limit = MAX_FRAME_BYTES): string {
	const text = JSON.stringify(frame);
	if (Buffer.byteLength(text) > limit)
		throw new FrameError(`a frame is over ${limit} bytes`);
	return `${text}\n`;
}

const NEWLINE = 0x0a;

/** Splits a byte stream into frames, refusing a line over the limit as soon as it passes it. */
export class FrameReader {
	#parts: Uint8Array[] = [];
	#size = 0;
	readonly #decoder = new TextDecoder("utf-8", { fatal: true });

	constructor(readonly limit = MAX_FRAME_BYTES) {}

	/** The complete frames `chunk` finishes, as parsed JSON; throws `FrameError` on a bad stream. */
	push(chunk: Uint8Array): unknown[] {
		const frames: unknown[] = [];
		let start = 0;
		for (;;) {
			const end = chunk.indexOf(NEWLINE, start);
			if (end < 0) break;
			const piece = chunk.subarray(start, end);
			this.#take(piece);
			const line = this.#join();
			if (line.length > 0) frames.push(this.#parse(line));
			start = end + 1;
		}
		if (start < chunk.length) this.#take(chunk.subarray(start));
		return frames;
	}

	#take(piece: Uint8Array): void {
		this.#size += piece.length;
		if (this.#size > this.limit) {
			this.#parts = [];
			throw new FrameError(`a frame is over ${this.limit} bytes`);
		}
		if (piece.length > 0) this.#parts.push(piece.slice());
	}

	#join(): Uint8Array {
		const line =
			this.#parts.length === 1
				? (this.#parts[0] as Uint8Array)
				: Buffer.concat(this.#parts);
		this.#parts = [];
		this.#size = 0;
		return line;
	}

	#parse(line: Uint8Array): unknown {
		try {
			return JSON.parse(this.#decoder.decode(line));
		} catch {
			throw new FrameError("a frame is not a JSON line");
		}
	}
}

const CONVERSATION = /^[A-Za-z0-9_-]{1,200}$/;

/** A conversation id the runner accepts: a channel segment, so never a dot name or a path. */
export function isConversationId(value: string): boolean {
	return CONVERSATION.test(value);
}

export function workspaceDirOf(
	conversation: string,
	root: string = RUNNER_WORKSPACES,
): string {
	return posix.join(root, conversation);
}

export function scratchDirOf(
	conversation: string,
	root: string = RUNNER_WORKSPACES,
): string {
	return posix.join(workspaceDirOf(conversation, root), ".tmp");
}

/**
 * `path` normalized when it is absolute and lexically `dir` or inside it, else undefined. Symlinks
 * are not looked at; the runner checks where they lead separately.
 */
export function confinedPath(dir: string, path: string): string | undefined {
	if (path.includes("\u0000") || !isAbsolute(path)) return undefined;
	const normal = posix.normalize(path);
	const base = posix.normalize(dir);
	return normal === base || normal.startsWith(`${base}/`) ? normal : undefined;
}

type Fields = Record<string, unknown>;

const fail = (message: string): never => {
	throw new FrameError(message);
};

function record(value: unknown): Fields {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		fail("a frame is not an object");
	return value as Fields;
}

function only(frame: Fields, keys: readonly string[]): void {
	for (const key of Object.keys(frame))
		if (!keys.includes(key)) fail(`a ${frame.type} frame has no ${key}`);
}

function text(frame: Fields, key: string): string {
	const value = frame[key];
	return typeof value === "string"
		? value
		: fail(`${frame.type}.${key} is not a string`);
}

function count(frame: Fields, key: string, min: number, max: number): number {
	const value = frame[key];
	return typeof value === "number" &&
		Number.isInteger(value) &&
		value >= min &&
		value <= max
		? value
		: fail(`${frame.type}.${key} is not a whole number in ${min}..${max}`);
}

function bool(frame: Fields, key: string): boolean {
	const value = frame[key];
	return typeof value === "boolean"
		? value
		: fail(`${frame.type}.${key} is not true or false`);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function base64(frame: Fields, key: string): string {
	const value = text(frame, key);
	return value.length % 4 === 0 && BASE64.test(value)
		? value
		: fail(`${frame.type}.${key} is not base64`);
}

function conversationOf(frame: Fields): string {
	const value = text(frame, "conversation");
	return isConversationId(value)
		? value
		: fail(`${frame.type}.conversation is not a conversation id`);
}

const ID = (frame: Fields) => count(frame, "id", 1, Number.MAX_SAFE_INTEGER);

/** A client frame checked field by field; throws `FrameError` for anything else. */
export function parseClientFrame(value: unknown): ClientFrame {
	const frame = record(value);
	const file = (extra: readonly string[] = []) =>
		only(frame, ["type", "id", "conversation", "path", ...extra]);
	switch (frame.type) {
		case "hello":
			only(frame, ["type", "version", "token"]);
			return frame.token === undefined
				? { type: "hello", version: count(frame, "version", 1, 1_000_000) }
				: {
						type: "hello",
						version: count(frame, "version", 1, 1_000_000),
						token: text(frame, "token"),
					};
		case "abort":
			only(frame, ["type", "id"]);
			return { type: "abort", id: ID(frame) };
		case "ping":
			only(frame, ["type", "id"]);
			return { type: "ping", id: ID(frame) };
		case "sweep":
			only(frame, ["type", "id", "keepDays"]);
			return {
				type: "sweep",
				id: ID(frame),
				keepDays: count(frame, "keepDays", 0, 100_000),
			};
		case "remove-workspace":
			only(frame, ["type", "id", "conversation"]);
			return {
				type: "remove-workspace",
				id: ID(frame),
				conversation: conversationOf(frame),
			};
		case "exec":
			only(frame, [
				"type",
				"id",
				"conversation",
				"command",
				"cwd",
				"timeoutMs",
				"maxOutputBytes",
			]);
			return {
				type: "exec",
				id: ID(frame),
				conversation: conversationOf(frame),
				command: text(frame, "command"),
				cwd: text(frame, "cwd"),
				timeoutMs: count(
					frame,
					"timeoutMs",
					1,
					RUNNER_CEILINGS.commandTimeoutMs,
				),
				maxOutputBytes: count(
					frame,
					"maxOutputBytes",
					1,
					RUNNER_CEILINGS.maxOutputBytes,
				),
			};
		case "read":
			file(["maxBytes"]);
			return {
				type: "read",
				id: ID(frame),
				conversation: conversationOf(frame),
				path: text(frame, "path"),
				maxBytes: count(frame, "maxBytes", 1, RUNNER_CEILINGS.maxFileBytes),
			};
		case "write":
			file(["data", "maxBytes"]);
			return {
				type: "write",
				id: ID(frame),
				conversation: conversationOf(frame),
				path: text(frame, "path"),
				data: base64(frame, "data"),
				maxBytes: count(frame, "maxBytes", 1, RUNNER_CEILINGS.maxFileBytes),
			};
		case "access": {
			file(["mode"]);
			const mode = frame.mode;
			if (mode !== "r" && mode !== "rw") fail("access.mode is not r or rw");
			return {
				type: "access",
				id: ID(frame),
				conversation: conversationOf(frame),
				path: text(frame, "path"),
				mode: mode as AccessMode,
			};
		}
		case "mkdir":
		case "stat":
		case "detect-image":
			file();
			return {
				type: frame.type,
				id: ID(frame),
				conversation: conversationOf(frame),
				path: text(frame, "path"),
			};
		default:
			return fail(`no frame type ${String(frame.type)}`);
	}
}

/** A server frame checked by shape; an `ok` result is checked by the request that awaits it. */
export function parseServerFrame(value: unknown): ServerFrame {
	const frame = record(value);
	switch (frame.type) {
		case "welcome":
			only(frame, ["type", "version"]);
			return {
				type: "welcome",
				version: count(frame, "version", 1, 1_000_000),
			};
		case "ok":
			only(frame, ["type", "id", "result"]);
			return { type: "ok", id: ID(frame), result: frame.result };
		case "error": {
			only(frame, ["type", "id", "code", "message"]);
			const code = text(frame, "code");
			if (!(RUNNER_ERROR_CODES as readonly string[]).includes(code))
				fail(`no error code ${code}`);
			const base = {
				type: "error" as const,
				code: code as RunnerErrorCode,
				message: text(frame, "message"),
			};
			return frame.id === undefined ? base : { ...base, id: ID(frame) };
		}
		case "data":
			only(frame, ["type", "id", "data"]);
			return { type: "data", id: ID(frame), data: base64(frame, "data") };
		case "exit":
			only(frame, ["type", "id", "code", "cut", "timedOut"]);
			return {
				type: "exit",
				id: ID(frame),
				code: count(frame, "code", 0, 255),
				cut: bool(frame, "cut"),
				timedOut: bool(frame, "timedOut"),
			};
		default:
			return fail(`no frame type ${String(frame.type)}`);
	}
}
