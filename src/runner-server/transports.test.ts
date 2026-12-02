import { afterAll, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { connect, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
	encodeFrame,
	FrameReader,
	RUNNER_TOKEN_FILE,
} from "../core/runner/protocol.ts";
import { RunnerServer } from "./server.ts";
import { unprivilegedHost } from "./testing/unprivileged-host.ts";
import {
	listenSocket,
	prepareSocketDir,
	relayStdio,
	writeBootToken,
} from "./transports.ts";

// A unix socket path must stay short, so the directory sits right under the system temp dir.
const base = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
const listening: Server[] = [];
afterAll(() => {
	for (const server of listening) server.close();
});

async function frames(
	stream: NodeJS.ReadableStream,
	count: number,
): Promise<unknown[]> {
	const reader = new FrameReader();
	const seen: unknown[] = [];
	for await (const chunk of stream as AsyncIterable<Uint8Array>) {
		seen.push(...reader.push(chunk));
		if (seen.length >= count) break;
	}
	return seen;
}

test("the socket directory must be private; a missing one is made private", async () => {
	const open = join(base, "open");
	mkdirSync(open);
	chmodSync(open, 0o755);
	await expect(prepareSocketDir(open)).rejects.toThrow(/0700/);
	const made = join(base, "made");
	const owner = await prepareSocketDir(made);
	expect(statSync(made).mode & 0o777).toBe(0o700);
	expect(owner).toBe(statSync(made).uid);
});

test("each boot writes a new token only the directory's owner can read", async () => {
	const dir = join(base, "tok");
	const owner = await prepareSocketDir(dir);
	const first = await writeBootToken(dir, owner);
	const second = await writeBootToken(dir, owner);
	expect(first).toMatch(/^[0-9a-f]{64}$/);
	expect(second).not.toBe(first);
	const file = join(dir, RUNNER_TOKEN_FILE);
	expect(readFileSync(file, "utf8")).toBe(second);
	expect(statSync(file).mode & 0o777).toBe(0o600);
});

async function serving() {
	const dir = join(base, `s${listening.length}`);
	const owner = await prepareSocketDir(dir);
	const token = await writeBootToken(dir, owner);
	const workspaces = mkdtempSync(join(tmpdir(), "runner-ws-"));
	const server = await RunnerServer.open({
		workspaces,
		host: unprivilegedHost(),
		token,
	});
	const socket = join(dir, "runner.sock");
	listening.push(await listenSocket(server, socket, owner));
	return { dir, socket, token };
}

test("a client on the socket is served once its hello carries the token", async () => {
	const { socket, token } = await serving();
	expect(statSync(socket).mode & 0o777).toBe(0o600);
	const conn = connect(socket);
	conn.write(encodeFrame({ type: "hello", version: 1, token }));
	conn.write(encodeFrame({ type: "ping", id: 1 }));
	expect(await frames(conn, 2)).toEqual([
		{ type: "welcome", version: 1 },
		{ type: "ok", id: 1, result: { version: 1, uptimeMs: expect.any(Number) } },
	]);
	conn.destroy();
	const stranger = connect(socket);
	stranger.write(encodeFrame({ type: "hello", version: 1, token: "guess" }));
	expect(await frames(stranger, 1)).toEqual([
		{ type: "error", code: "auth", message: expect.any(String) },
	]);
	stranger.destroy();
});

test("the stdio relay adds the boot token to the client's hello and passes the rest through", async () => {
	const { dir, socket } = await serving();
	const input = new PassThrough();
	const output = new PassThrough();
	const relay = relayStdio({
		socket,
		tokenFile: join(dir, RUNNER_TOKEN_FILE),
		input,
		output,
	});
	input.write(encodeFrame({ type: "hello", version: 1 }));
	input.write(encodeFrame({ type: "ping", id: 7 }));
	expect(await frames(output, 2)).toEqual([
		{ type: "welcome", version: 1 },
		{ type: "ok", id: 7, result: { version: 1, uptimeMs: expect.any(Number) } },
	]);
	input.end();
	await relay;
});
