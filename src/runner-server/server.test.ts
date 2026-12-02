import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerFrame } from "../core/runner/protocol.ts";
import { RunnerServer } from "./server.ts";
import { FIRST_UID } from "./state.ts";
import { unprivilegedHost } from "./testing/unprivileged-host.ts";

const DAY = 24 * 60 * 60 * 1000;

async function setup(token?: string) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "runner-server-")));
	const host = unprivilegedHost();
	let now = Date.now();
	const server = await RunnerServer.open({
		workspaces: root,
		host,
		token,
		now: () => now,
	});
	return {
		root,
		host,
		server,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

type Client = ReturnType<typeof client>;

function client(server: RunnerServer) {
	const frames: ServerFrame[] = [];
	let closed = false;
	const waiters: (() => void)[] = [];
	const conn = server.connect({
		send: (frame) => {
			frames.push(frame);
			for (const wake of waiters.splice(0)) wake();
		},
		close: () => {
			closed = true;
			for (const wake of waiters.splice(0)) wake();
		},
	});
	const until = async (check: () => boolean) => {
		while (!check())
			await new Promise<void>((resolve) => waiters.push(resolve));
	};
	const ended = (id: number) => (frame: ServerFrame) =>
		"id" in frame &&
		frame.id === id &&
		(frame.type === "ok" || frame.type === "error" || frame.type === "exit");
	return {
		frames,
		conn,
		isClosed: () => closed,
		until,
		send: (frame: object) => conn.receive(frame),
		async request(frame: Record<string, unknown> & { id: number }) {
			conn.receive(frame);
			await until(() => frames.some(ended(frame.id)));
			const end = frames.find(ended(frame.id)) as ServerFrame;
			const output = frames
				.filter(
					(f): f is Extract<ServerFrame, { type: "data" }> =>
						f.type === "data" && f.id === frame.id,
				)
				.map((f) => Buffer.from(f.data, "base64").toString())
				.join("");
			return { end, output };
		},
	};
}

async function hello(server: RunnerServer, token?: string): Promise<Client> {
	const c = client(server);
	c.send(
		token === undefined
			? { type: "hello", version: 1 }
			: { type: "hello", version: 1, token },
	);
	await c.until(() => c.frames.length > 0 || c.isClosed());
	expect(c.frames[0]).toEqual({ type: "welcome", version: 1 });
	return c;
}

const exec = (
	id: number,
	conversation: string,
	command: string,
	root: string,
) => ({
	type: "exec",
	id,
	conversation,
	command,
	cwd: join(root, conversation),
	timeoutMs: 10_000,
	maxOutputBytes: 1024 * 1024,
});

test("the token is checked: missing or wrong closes the stream, right is welcomed", async () => {
	const { server } = await setup("s3cret-token");
	for (const bad of [
		{ type: "hello", version: 1 },
		{ type: "hello", version: 1, token: "wrong" },
	]) {
		const c = client(server);
		c.send(bad);
		await c.until(() => c.isClosed());
		expect(c.frames).toEqual([
			{ type: "error", code: "auth", message: expect.any(String) },
		]);
	}
	await hello(server, "s3cret-token");
});

test("a request before the hello, or another version, closes the stream", async () => {
	const { server } = await setup();
	const early = client(server);
	early.send({ type: "ping", id: 1 });
	await early.until(() => early.isClosed());
	expect(early.frames[0]).toMatchObject({ type: "error", code: "bad-frame" });
	const later = client(server);
	later.send({ type: "hello", version: 2 });
	await later.until(() => later.isClosed());
	expect(later.frames[0]).toMatchObject({ type: "error", code: "version" });
});

test("a bad request is answered and the stream goes on", async () => {
	const { server } = await setup();
	const c = await hello(server);
	c.send({ type: "exec", id: 5, conversation: "../x" });
	await c.until(() => c.frames.length > 1);
	expect(c.frames[1]).toMatchObject({
		type: "error",
		id: 5,
		code: "bad-frame",
	});
	expect((await c.request({ type: "ping", id: 6 })).end).toMatchObject({
		type: "ok",
		result: { version: 1 },
	});
});

test("commands of one conversation run one at a time, conversations run side by side", async () => {
	const { server, root, host } = await setup();
	const c = await hello(server);
	const order: string[] = [];
	const track = (name: string, done: Promise<unknown>) =>
		done.then(() => order.push(name));
	await Promise.all([
		track("a1", c.request(exec(1, "conv-a", "sleep 1.5; echo a1", root))),
		track("a2", c.request(exec(2, "conv-a", "echo a2", root))),
		track("b1", c.request(exec(3, "conv-b", "sleep 0.1; echo b1", root))),
	]);
	expect(order).toEqual(["b1", "a1", "a2"]);
	// Every exec ends by killing whatever its conversation's uid left running.
	expect(host.killed.filter((uid) => uid === FIRST_UID).length).toBe(2);
	expect(host.killed).toContain(FIRST_UID + 1);
});

test("exec streams output and ends with exit; a cwd outside the workspace is refused", async () => {
	const { server, root } = await setup();
	const c = await hello(server);
	const ok = await c.request(exec(1, "conv-a", "pwd; exit 4", root));
	expect(ok.output.trim()).toBe(join(root, "conv-a"));
	expect(ok.end).toEqual({
		type: "exit",
		id: 1,
		code: 4,
		cut: false,
		timedOut: false,
	});
	const outside = await c.request({
		...exec(2, "conv-a", "pwd", root),
		cwd: join(root, "conv-b"),
	});
	expect(outside.end).toMatchObject({ type: "error", code: "outside" });
});

test("a command's text never reaches the argv of what runs it, and runs as written", async () => {
	const { server, root, host } = await setup();
	const c = await hello(server);
	const command = [
		"X='TOPSECRET-A'; echo \"$X\"",
		"cat <<'EOF'",
		"a $literal line \\",
		"EOF",
		"read -r got || echo no-stdin",
		"exit 5",
	].join("\n");
	const ran = await c.request(exec(1, "conv-a", command, root));
	expect(ran.output).toBe("TOPSECRET-A\na $literal line \\\nno-stdin\n");
	expect(ran.end).toMatchObject({ type: "exit", code: 5 });
	const argv = host.ran.at(-1)?.argv ?? [];
	expect(argv.join(" ")).not.toContain("TOPSECRET");
	expect(argv[0]).toBe("bash");
});

test("abort drops a queued request and kills a running one", async () => {
	const { server, root } = await setup();
	const c = await hello(server);
	const first = c.request(exec(1, "conv-a", "echo started; sleep 30", root));
	const second = c.request(exec(2, "conv-a", "echo never", root));
	// Running for sure, so the abort below kills it rather than refusing it unstarted.
	await c.until(() => c.frames.some((f) => f.type === "data"));
	c.send({ type: "abort", id: 2 });
	expect((await second).end).toMatchObject({ type: "error", code: "aborted" });
	c.send({ type: "abort", id: 1 });
	expect((await first).end).toMatchObject({ type: "exit", code: 137 });
});

test("a closed connection kills what it started", async () => {
	const { server, root, host } = await setup();
	const c = await hello(server);
	void c.request(exec(1, "conv-a", "echo started; sleep 30", root));
	await c.until(() => c.frames.some((f) => f.type === "data"));
	const started = Date.now();
	c.conn.closed();
	while (!host.killed.includes(FIRST_UID)) await Bun.sleep(20);
	expect(Date.now() - started).toBeLessThan(3_000);
});

test("files go through the helper: write, read, stat, and refusals by path", async () => {
	const { server, root } = await setup();
	const c = await hello(server);
	const dir = join(root, "conv-a");
	const data = Buffer.from("hello runner").toString("base64");
	expect(
		(
			await c.request({
				type: "write",
				id: 1,
				conversation: "conv-a",
				path: join(dir, "note.txt"),
				data,
				maxBytes: 100,
			})
		).end,
	).toEqual({ type: "ok", id: 1, result: {} });
	expect(
		(
			await c.request({
				type: "read",
				id: 2,
				conversation: "conv-a",
				path: join(dir, "note.txt"),
				maxBytes: 100,
			})
		).end,
	).toEqual({ type: "ok", id: 2, result: { data } });
	expect(
		(
			await c.request({
				type: "stat",
				id: 3,
				conversation: "conv-a",
				path: join(dir, "note.txt"),
			})
		).end,
	).toMatchObject({ type: "ok", result: { kind: "file", size: 12 } });
	for (const path of [join(dir, "..", "conv-b", "x"), join(root, "conv-b")])
		expect(
			(
				await c.request({
					type: "read",
					id: 4,
					conversation: "conv-a",
					path,
					maxBytes: 100,
				})
			).end,
		).toMatchObject({ type: "error", code: "outside" });
});

test("a file operation runs none of the conversation's files, and kills what the uid left running", async () => {
	const { server, root, host } = await setup();
	const c = await hello(server);
	const dir = join(root, "conv-a");
	await c.request(exec(1, "conv-a", "true", root));
	const marker = join(root, "preload-ran");
	// What a conversation could plant to have the helper run its code: a config with a preload, and an env file.
	writeFileSync(join(dir, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
	writeFileSync(
		join(dir, "evil.ts"),
		`require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`,
	);
	writeFileSync(join(dir, ".env"), "BUN_CONFIG_VERBOSE_FETCH=curl\n");
	writeFileSync(join(dir, "note.txt"), "hi");
	const killedBefore = host.killed.length;
	const read = await c.request({
		type: "read",
		id: 2,
		conversation: "conv-a",
		path: join(dir, "note.txt"),
		maxBytes: 100,
	});
	expect(read.end).toMatchObject({ type: "ok" });
	expect(existsSync(marker)).toBe(false);
	expect(host.killed.slice(killedBefore)).toEqual([FIRST_UID]);
	const helper = host.ran.at(-1)?.argv ?? [];
	expect(helper).toContain("--no-env-file");
});

test("sweep removes workspaces idle past the days given, and remove-workspace removes one", async () => {
	const { server, root, host, advance } = await setup();
	const c = await hello(server);
	await c.request(exec(1, "old", "touch f", root));
	advance(20 * DAY);
	await c.request(exec(2, "recent", "touch f", root));
	advance(11 * DAY);
	host.killed.length = 0;
	expect((await c.request({ type: "sweep", id: 3, keepDays: 30 })).end).toEqual(
		{
			type: "ok",
			id: 3,
			result: { removed: ["old"] },
		},
	);
	expect(existsSync(join(root, "old"))).toBe(false);
	expect(existsSync(join(root, "recent", "f"))).toBe(true);
	expect(host.killed).toEqual([FIRST_UID]);
	expect(
		(
			await c.request({
				type: "remove-workspace",
				id: 4,
				conversation: "recent",
			})
		).end,
	).toEqual({ type: "ok", id: 4, result: { removed: true } });
	expect(existsSync(join(root, "recent"))).toBe(false);
});
