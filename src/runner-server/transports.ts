import { randomBytes } from "node:crypto";
import {
	chmod,
	chown,
	lstat,
	mkdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { Duplex, Readable, Writable } from "node:stream";
import {
	encodeFrame,
	FrameError,
	FrameReader,
	MAX_FRAME_BYTES,
	parseClientFrame,
	RUNNER_TOKEN_FILE,
} from "../core/runner/protocol.ts";
import type { RunnerServer } from "./server.ts";

/**
 * Checks the socket directory, making it when missing, and returns its owner: the one account
 * (the bot's, in a sidecar) that may reach the socket and read the token. A directory any other
 * account can enter is refused, so conversation uids never reach the socket.
 */
export async function prepareSocketDir(dir: string): Promise<number> {
	let info = await lstat(dir).catch(() => undefined);
	if (info === undefined) {
		await mkdir(dir, { recursive: true, mode: 0o700 });
		await chmod(dir, 0o700);
		info = await lstat(dir);
	}
	if (!info.isDirectory()) throw new Error(`${dir} is not a directory`);
	if ((info.mode & 0o077) !== 0)
		throw new Error(
			`${dir} is mode ${(info.mode & 0o777).toString(8)}; the runner's socket directory must be 0700 (for a tmpfs, mount it with mode=0700)`,
		);
	return info.uid;
}

/** Writes a fresh random token for this boot to `<dir>/token`, mode 0600, owned by `owner`. */
export async function writeBootToken(
	dir: string,
	owner: number,
): Promise<string> {
	const token = randomBytes(32).toString("hex");
	const file = join(dir, RUNNER_TOKEN_FILE);
	const temp = `${file}.tmp`;
	await rm(temp, { force: true });
	await writeFile(temp, token, { mode: 0o600, flag: "wx" });
	await chown(temp, owner, -1);
	await rename(temp, file);
	return token;
}

/** Serves one client stream: frames in, frames out; a broken stream ends the connection. */
export function serveStream(server: RunnerServer, stream: Duplex): void {
	const reader = new FrameReader();
	let ended = false;
	const conn = server.connect({
		send: (frame) => {
			if (ended) return;
			try {
				stream.write(encodeFrame(frame));
			} catch (error) {
				stream.write(
					encodeFrame({
						type: "error",
						...("id" in frame ? { id: frame.id } : {}),
						code: "failed",
						message: (error as Error).message,
					}),
				);
			}
		},
		close: () => {
			ended = true;
			stream.end();
		},
	});
	stream.on("data", (chunk: Buffer) => {
		if (ended) return;
		try {
			for (const value of reader.push(chunk)) conn.receive(value);
		} catch (error) {
			const message =
				error instanceof FrameError ? error.message : String(error);
			stream.write(encodeFrame({ type: "error", code: "bad-frame", message }));
			ended = true;
			stream.end();
			conn.closed();
		}
	});
	stream.on("error", () => undefined);
	stream.on("close", () => {
		ended = true;
		conn.closed();
	});
}

/** Listens on the unix socket `path`, mode 0600 and owned by `owner`, replacing a stale one. */
export async function listenSocket(
	server: RunnerServer,
	path: string,
	owner: number,
): Promise<Server> {
	const stale = await lstat(path).catch(() => undefined);
	if (stale?.isSocket()) await rm(path);
	else if (stale !== undefined)
		throw new Error(`${path} exists and is not a socket`);
	const listener = createServer((socket: Socket) =>
		serveStream(server, socket),
	);
	await new Promise<void>((resolve, reject) => {
		listener.once("error", reject);
		listener.listen(path, () => {
			listener.off("error", reject);
			resolve();
		});
	});
	await chmod(path, 0o600);
	await chown(path, owner, -1);
	return listener;
}

/**
 * `serve --stdio`: relays one client on stdin and stdout (a `docker exec -i` from the host) to the
 * running server's socket. The relay adds the boot token to the client's hello, so whoever may
 * exec into the container needs no token: Docker access is the authentication.
 */
export async function relayStdio(options: {
	socket: string;
	tokenFile: string;
	input: Readable;
	output: Writable;
}): Promise<void> {
	const token = (await readFile(options.tokenFile, "utf8")).trim();
	const conn = connect(options.socket);
	await new Promise<void>((resolve, reject) => {
		conn.once("connect", resolve);
		conn.once("error", reject);
	});
	const done = new Promise<void>((resolve) =>
		conn.once("close", () => resolve()),
	);
	conn.on("error", () => undefined);
	conn.pipe(options.output);
	let first: Buffer | undefined = Buffer.alloc(0);
	const forward = (chunk: Buffer) => {
		if (first === undefined) {
			conn.write(chunk);
			return;
		}
		first = Buffer.concat([first, chunk]);
		const end = first.indexOf(0x0a);
		if (end < 0) {
			if (first.length > MAX_FRAME_BYTES) conn.destroy();
			return;
		}
		const line = first.subarray(0, end).toString();
		const rest = first.subarray(end + 1);
		first = undefined;
		let hello: string;
		try {
			const frame = parseClientFrame(JSON.parse(line));
			hello =
				frame.type === "hello" ? encodeFrame({ ...frame, token }) : `${line}\n`;
		} catch {
			// Not a hello: passed on as it came, and the server refuses it.
			hello = `${line}\n`;
		}
		conn.write(hello);
		if (rest.length > 0) conn.write(rest);
	};
	options.input.on("data", forward);
	options.input.once("end", () => conn.end());
	options.input.once("error", () => conn.destroy());
	await done;
	options.input.off("data", forward);
	// The last frames are flushed before the caller may exit.
	if (!options.output.writableFinished && !options.output.destroyed)
		await new Promise<void>((resolve) => options.output.end(() => resolve()));
}
