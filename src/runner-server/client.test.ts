import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER_TOKEN_FILE, workspaceDirOf } from "../core/runner/protocol.ts";
import { RunnerClient } from "../core/runner/runner-client.ts";
import { socketDriver } from "../core/runner/runner-drivers.ts";
import { RunnerError } from "../core/runner/runner-port.ts";
import { RunnerServer } from "./server.ts";
import { unprivilegedHost } from "./testing/unprivileged-host.ts";
import { serveStream, writeBootToken } from "./transports.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const done of cleanup.splice(0).reverse()) done();
});

/** Serves `server` on the unix socket `path`; `drop` ends every stream, as a dying runner does. */
async function listen(server: RunnerServer, path: string) {
	const sockets = new Set<Socket>();
	const listener: Server = createServer((socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
		serveStream(server, socket);
	});
	await new Promise<void>((done) => listener.listen(path, () => done()));
	return {
		drop: async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((done) => listener.close(() => done()));
		},
	};
}

/** A runner server on a unix socket in a temp dir, as a sidecar runs one, with its boot token. */
async function sidecar() {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "rc-")));
	const root = join(dir, "ws");
	const socket = join(dir, "runner.sock");
	const uid = process.getuid?.() ?? 0;
	const token = await writeBootToken(dir, uid);
	const server = await RunnerServer.open({
		workspaces: root,
		host: unprivilegedHost(),
		token,
	});
	let listener = await listen(server, socket);
	const client = new RunnerClient(socketDriver(socket));
	cleanup.push(() => {
		client.end();
		void listener.drop();
		rmSync(dir, { recursive: true, force: true });
	});
	return {
		dir,
		root,
		socket,
		client,
		/** The runner restarts: a new server with a new token on the same socket. */
		restart: async () => {
			await listener.drop();
			const fresh = await writeBootToken(dir, uid);
			const next = await RunnerServer.open({
				workspaces: root,
				host: unprivilegedHost(),
				token: fresh,
			});
			listener = await listen(next, socket);
		},
	};
}

describe("the runner client over a sidecar's socket", () => {
	test("runs a command in the conversation's workspace, streaming its output", async () => {
		const { root, client } = await sidecar();
		const chunks: string[] = [];
		const exit = await client.exec({
			conversation: "c1",
			command: "pwd; echo out; exit 3",
			cwd: workspaceDirOf("c1", root),
			timeoutMs: 10_000,
			maxOutputBytes: 1024,
			onData: (chunk) => chunks.push(chunk.toString()),
		});
		expect(exit).toEqual({ code: 3, cut: false, timedOut: false });
		expect(chunks.join("")).toBe(`${workspaceDirOf("c1", root)}\nout\n`);
	});

	test("writes, stats, reads and detects files, and many requests share one stream", async () => {
		const { root, client } = await sidecar();
		const dir = workspaceDirOf("c1", root);
		const png = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0,
		]);
		await client.mkdir("c1", `${dir}/sub`);
		await Promise.all([
			client.write("c1", `${dir}/sub/a.txt`, Buffer.from("hello"), 1024),
			client.write("c1", `${dir}/b.png`, png, 1024),
		]);
		expect((await client.read("c1", `${dir}/sub/a.txt`, 1024)).toString()).toBe(
			"hello",
		);
		expect(await client.stat("c1", `${dir}/sub/a.txt`)).toMatchObject({
			kind: "file",
			size: 5,
			path: `${dir}/sub/a.txt`,
		});
		expect(await client.detectImage("c1", `${dir}/b.png`)).toBe("image/png");
		expect(await client.detectImage("c1", `${dir}/sub/a.txt`)).toBeNull();
		await client.access("c1", `${dir}/sub/a.txt`, "rw");
		expect((await client.ping()).version).toBe(1);
	});

	test("a path outside the workspace and a missing file are refused with the runner's codes", async () => {
		const { root, client } = await sidecar();
		const refusal = (promise: Promise<unknown>) =>
			promise.then(
				() => undefined,
				(error: unknown) => error,
			);
		const outside = await refusal(client.read("c1", "/etc/hosts", 1024));
		expect(outside).toBeInstanceOf(RunnerError);
		expect((outside as RunnerError).code).toBe("outside");
		const other = await refusal(
			client.read("c1", `${workspaceDirOf("c2", root)}/x`, 1024),
		);
		expect((other as RunnerError).code).toBe("outside");
		const missing = await refusal(
			client.stat("c1", `${workspaceDirOf("c1", root)}/nope`),
		);
		expect((missing as RunnerError).code).toBe("not-found");
	});

	test("removes a workspace and sweeps idle ones", async () => {
		const { root, client } = await sidecar();
		const dir = workspaceDirOf("c1", root);
		await client.write("c1", `${dir}/a.txt`, Buffer.from("x"), 1024);
		expect(await client.removeWorkspace("c1")).toBe(true);
		expect(await client.removeWorkspace("c1")).toBe(false);
		expect(await client.sweep(30)).toEqual([]);
	});

	test("an abort stops a running command", async () => {
		const { root, client } = await sidecar();
		const controller = new AbortController();
		const started = Date.now();
		const running = client.exec({
			conversation: "c1",
			command: "echo started; sleep 20",
			cwd: workspaceDirOf("c1", root),
			timeoutMs: 60_000,
			maxOutputBytes: 1024,
			onData: () => controller.abort(),
			signal: controller.signal,
		});
		const exit = await running;
		expect(exit.code).toBeGreaterThan(128);
		expect(Date.now() - started).toBeLessThan(10_000);
	});

	test("a restarted runner's new token is read again, and a broken stream is opened anew", async () => {
		const { client, restart } = await sidecar();
		expect((await client.ping()).version).toBe(1);
		await restart();
		// The old stream closed with the old runner; the next call opens a new one with the new token.
		await Bun.sleep(50);
		expect((await client.ping()).version).toBe(1);
	});

	test("a wrong token is refused, and no socket is unreachable, both as runner errors", async () => {
		const { dir, socket } = await sidecar();
		writeFileSync(join(dir, RUNNER_TOKEN_FILE), "not the token");
		const wrong = new RunnerClient(socketDriver(socket));
		cleanup.push(() => wrong.end());
		const refused = await wrong.ping().catch((error: unknown) => error);
		expect((refused as RunnerError).code).toBe("auth");
		const none = new RunnerClient(socketDriver(join(dir, "missing.sock")));
		cleanup.push(() => none.end());
		const gone = await none.ping().catch((error: unknown) => error);
		expect(gone).toBeInstanceOf(RunnerError);
		expect((gone as RunnerError).code).toBe("unreachable");
		expect((gone as Error).message).toContain("the runner is not reachable");
	});
});
