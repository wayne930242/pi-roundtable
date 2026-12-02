import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	encodeFrame,
	FrameReader,
	parseServerFrame,
	RUNNER_DEFAULTS,
	RUNNER_TOKEN_FILE,
	type ServerFrame,
	workspaceDirOf,
} from "../core/runner/protocol.ts";
import { runnerIsolationArgs } from "../core/runner/runner-drivers.ts";
import { FIRST_UID } from "./state.ts";

/**
 * Docker Desktop does not share host unix sockets into Linux containers, so the socket transport is
 * unreachable there; run on a native Linux host with RUNNER_DOCKER_TEST=1, as CI does.
 */
const enabled =
	process.env.RUNNER_DOCKER_TEST === "1" && process.platform === "linux";
const ROOT = resolve(import.meta.dir, "../..");
const IMAGE = "pi-roundtable-runner:test";
const suffix = `${process.pid}-${Date.now()}`;
const STDIO_CONTAINER = `roundtable-runner-test-${suffix}`;
const SOCKET_CONTAINER = `roundtable-runner-sock-${suffix}`;
const VOLUME = `roundtable-runner-test-ws-${suffix}`;

async function docker(...args: string[]) {
	const child = Bun.spawn(["docker", ...args], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	return { stdout: stdout.trim(), stderr: stderr.trim(), code };
}

/** The production flags a host runs the runner with (runner/Dockerfile), as the docker driver does. */
const RUN_FLAGS = [
	...runnerIsolationArgs(),
	"--memory",
	"1g",
	"--pids-limit",
	"256",
];

/**
 * A sidecar run without the flags that close the directories every uid may write: a plain
 * `--tmpfs /tmp` and Docker's own IPC namespace with its `/dev/shm`. The server closes them itself.
 */
const LOOSE_FLAGS = RUN_FLAGS.flatMap((flag, i, all) =>
	flag === "--ipc" || all[i - 1] === "--ipc"
		? []
		: flag === "/tmp:mode=0755"
			? ["/tmp"]
			: [flag],
);

/** As a conversation's uid: whether it can create anything in /tmp, /dev/shm, or the message queues. */
const SHARED_WRITES = [
	'for d in /tmp /dev/shm /dev/mqueue; do touch $d/probe 2>/dev/null && echo "wrote $d"; done',
	`python3 -c 'import ctypes, os; c = ctypes.CDLL(None, use_errno=True); r = c.mq_open(b"/rt-probe", os.O_CREAT | os.O_RDWR, 0o600, None); print("mq", r, ctypes.get_errno())'`,
].join("; ");

/** A protocol client over any byte stream, enough for the test. */
function frameClient(write: (text: string) => void) {
	const reader = new FrameReader();
	const frames: ServerFrame[] = [];
	const waiters: (() => void)[] = [];
	let nextId = 1;
	const until = async (check: () => boolean) => {
		while (!check())
			await new Promise<void>((resolve) => waiters.push(resolve));
	};
	const ends = (id: number) => (f: ServerFrame) =>
		"id" in f && f.id === id && ["ok", "error", "exit"].includes(f.type);
	return {
		frames,
		feed(chunk: Uint8Array) {
			for (const value of reader.push(chunk))
				frames.push(parseServerFrame(value));
			for (const wake of waiters.splice(0)) wake();
		},
		async hello(token?: string) {
			write(
				encodeFrame({ type: "hello", version: 1, ...(token ? { token } : {}) }),
			);
			await until(() => frames.length > 0);
			return frames[0];
		},
		async request(frame: Record<string, unknown>) {
			const id = nextId++;
			write(encodeFrame({ ...frame, id }));
			await until(() => frames.some(ends(id)));
			const output = frames
				.filter((f) => f.type === "data" && f.id === id)
				.map((f) =>
					Buffer.from((f as { data: string }).data, "base64").toString(),
				)
				.join("");
			return { end: frames.find(ends(id)) as ServerFrame, output };
		},
	};
}

type Client = ReturnType<typeof frameClient>;
let client: Client;
let relay: ReturnType<typeof Bun.spawn> | undefined;

async function exec(conversation: string, command: string, timeoutMs = 30_000) {
	return client.request({
		type: "exec",
		conversation,
		command,
		cwd: workspaceDirOf(conversation),
		timeoutMs,
		maxOutputBytes: RUNNER_DEFAULTS.maxOutputBytes,
	});
}

/**
 * Processes running as `uid` in the container, seen from root there, zombies included: a killed
 * process still holds a pid until it is reaped. Waits a moment for the reaping.
 */
async function processesOf(uid: number): Promise<string> {
	let seen = "";
	for (let i = 0; i < 20; i++) {
		seen = (
			await docker(
				"exec",
				STDIO_CONTAINER,
				"ps",
				"-u",
				String(uid),
				"-o",
				"pid=,stat=,comm=",
			)
		).stdout;
		if (seen === "") break;
		await Bun.sleep(100);
	}
	return seen;
}

beforeAll(async () => {
	if (!enabled) return;
	const build = Bun.spawn(
		["docker", "build", "-t", IMAGE, "-f", "runner/Dockerfile", "."],
		{ cwd: ROOT, stdout: "inherit", stderr: "inherit" },
	);
	expect(await build.exited).toBe(0);
	const run = await docker(
		"run",
		"-d",
		"--name",
		STDIO_CONTAINER,
		...RUN_FLAGS,
		"--tmpfs",
		"/run/roundtable-runner:mode=0700",
		"--volume",
		`${VOLUME}:/roundtable-runner/ws`,
		IMAGE,
	);
	expect(run.code).toBe(0);
	// The server writes its token once it listens; the relay needs both.
	for (let i = 0; i < 100; i++) {
		const ready = await docker(
			"exec",
			STDIO_CONTAINER,
			"test",
			"-S",
			"/run/roundtable-runner/runner.sock",
		);
		if (ready.code === 0) break;
		await Bun.sleep(100);
	}
	const child = Bun.spawn(
		[
			"docker",
			"exec",
			"-i",
			STDIO_CONTAINER,
			"roundtable-runner",
			"serve",
			"--stdio",
		],
		{ stdin: "pipe", stdout: "pipe", stderr: "inherit" },
	);
	relay = child;
	client = frameClient((text) => {
		child.stdin.write(text);
		child.stdin.flush();
	});
	void (async () => {
		for await (const chunk of child.stdout) client.feed(chunk);
	})();
	expect(await client.hello()).toEqual({ type: "welcome", version: 1 });
}, 900_000);

afterAll(async () => {
	if (!enabled) return;
	relay?.kill();
	await docker("rm", "-f", STDIO_CONTAINER, SOCKET_CONTAINER);
	await docker("volume", "rm", "-f", VOLUME);
	await docker("image", "rm", IMAGE);
});

test.skipIf(!enabled)(
	"each conversation runs as its own uid and cannot read another's files",
	async () => {
		expect(
			(await exec("conv-a", "echo private > secret.txt; id -u; id -G")).output,
		).toBe(`${FIRST_UID}\n${FIRST_UID}\n`);
		expect((await exec("conv-b", "id -u")).output).toBe(`${FIRST_UID + 1}\n`);
		const peek = await exec(
			"conv-b",
			"cat /roundtable-runner/ws/conv-a/secret.txt",
		);
		expect(peek.end).toMatchObject({ type: "exit", code: 1 });
		expect(peek.output).toContain("Permission denied");
		const list = await exec("conv-b", "ls /roundtable-runner/ws");
		expect(list.output).toContain("Permission denied");
		const read = await client.request({
			type: "read",
			conversation: "conv-b",
			path: `${workspaceDirOf("conv-a")}/secret.txt`,
			maxBytes: 100,
		});
		expect(read.end).toMatchObject({ type: "error", code: "outside" });
		const link = await exec(
			"conv-b",
			"ln -s /roundtable-runner/ws/conv-a/secret.txt peek",
		);
		expect(link.end).toMatchObject({ code: 0 });
		const followed = await client.request({
			type: "read",
			conversation: "conv-b",
			path: `${workspaceDirOf("conv-b")}/peek`,
			maxBytes: 100,
		});
		// The helper runs as conv-b's uid: it cannot even resolve the link into conv-a's directory.
		expect(followed.end).toMatchObject({ type: "error", code: "denied" });
		expect(JSON.stringify(followed.end)).not.toContain("private");
		// The helper's own round trip, and what it writes is the conversation's and private.
		const note = `${workspaceDirOf("conv-b")}/note.txt`;
		const data = Buffer.from("from the helper").toString("base64");
		expect(
			(
				await client.request({
					type: "write",
					conversation: "conv-b",
					path: note,
					data,
					maxBytes: 100,
				})
			).end,
		).toMatchObject({ type: "ok" });
		expect(
			(
				await client.request({
					type: "read",
					conversation: "conv-b",
					path: note,
					maxBytes: 100,
				})
			).end,
		).toMatchObject({ type: "ok", result: { data } });
		expect((await exec("conv-b", "stat -c '%u %a' note.txt")).output).toBe(
			`${FIRST_UID + 1} 600\n`,
		);
	},
	60_000,
);

test.skipIf(!enabled)(
	"a command holds no privilege, no host variable, and no writable image",
	async () => {
		const env = await exec("conv-a", "env");
		const names = env.output
			.split("\n")
			.filter(Boolean)
			.map((line) => line.slice(0, line.indexOf("=")))
			.filter((name) => !["PWD", "SHLVL", "_", "OLDPWD"].includes(name))
			.sort();
		expect(names).toEqual(["HOME", "LANG", "PATH", "TERM", "TMPDIR"]);
		const caps = await exec(
			"conv-a",
			"grep -E '^Cap(Prm|Eff|Inh|Amb)' /proc/self/status; grep NoNewPrivs /proc/self/status",
		);
		for (const line of caps.output.trim().split("\n").slice(0, 4))
			expect(line).toMatch(/\t0+$/);
		expect(caps.output).toContain("NoNewPrivs:\t1");
		expect((await exec("conv-a", "cat /proc/1/environ")).end).toMatchObject({
			code: 1,
		});
		expect((await exec("conv-a", "touch /opt/x")).end).toMatchObject({
			code: 1,
		});
		expect(
			(await exec("conv-a", "ls /run/roundtable-runner")).output,
		).toContain("Permission denied");
	},
	60_000,
);

test.skipIf(!enabled)(
	"another conversation cannot read a running command's script in /proc",
	async () => {
		const marker = `TOPSECRET-${suffix}`;
		const ready = `ready-${suffix}`;
		const running = exec(
			"conv-a",
			`X=${marker}; echo ${ready}; sleep 5; echo "$X" >/dev/null`,
		);
		const said = (text: string) =>
			client.frames.some(
				(f) =>
					f.type === "data" &&
					Buffer.from(f.data, "base64").toString().includes(text),
			);
		while (!said(ready)) await Bun.sleep(50);
		const scan = await exec(
			"conv-b",
			"for f in /proc/[0-9]*/cmdline; do tr '\\0' ' ' < \"$f\"; echo; done 2>/dev/null",
		);
		// conv-a's processes are visible (no hidepid), so the scan did see them; the script is not.
		expect(scan.output).toContain("sleep 5");
		expect(scan.output).not.toContain(marker);
		expect((await running).end).toMatchObject({ type: "exit", code: 0 });
	},
	60_000,
);

test.skipIf(!enabled)(
	"a file operation runs no config the conversation planted, and leaves nothing running",
	async () => {
		const dir = workspaceDirOf("conv-d");
		const uid = Number((await exec("conv-d", "id -u")).output.trim());
		const planted = await exec(
			"conv-d",
			[
				"printf 'preload = [\"./evil.ts\"]\\n' > bunfig.toml",
				"cp bunfig.toml .bunfig.toml",
				`printf 'require("node:fs").writeFileSync("${dir}/PRELOAD-RAN", "x");\\n' > evil.ts`,
				"printf 'BUN_CONFIG_PRELOAD=./evil.ts\\n' > .env",
				"echo hi > note.txt",
			].join("; "),
		);
		expect(planted.end).toMatchObject({ code: 0 });
		const read = await client.request({
			type: "read",
			conversation: "conv-d",
			path: `${dir}/note.txt`,
			maxBytes: 100,
		});
		expect(read.end).toMatchObject({ type: "ok" });
		expect(await processesOf(uid)).toBe("");
		expect((await exec("conv-d", "ls -A")).output).not.toContain("PRELOAD-RAN");
	},
	60_000,
);

test.skipIf(!enabled)(
	"no directory is writable by every uid: /tmp, /dev/shm, and the message queues are closed",
	async () => {
		const tried = await exec("conv-a", SHARED_WRITES);
		expect(tried.output).not.toContain("wrote");
		// mq_open fails with EACCES (13): the queue root is root's.
		expect(tried.output).toContain("mq -1 13");
	},
	60_000,
);

test.skipIf(!enabled)(
	"the network is unreachable",
	async () => {
		expect((await exec("conv-a", "ls /sys/class/net")).output.trim()).toBe(
			"lo",
		);
		expect(
			(await exec("conv-a", "getent hosts example.com")).end,
		).not.toMatchObject({ code: 0 });
		expect(
			(await exec("conv-a", "exec 3<>/dev/tcp/example.com/80", 10_000)).end,
		).not.toMatchObject({ code: 0 });
	},
	60_000,
);

test.skipIf(!enabled)(
	"a background process is gone once its call returns",
	async () => {
		const started = await exec(
			"conv-a",
			"nohup sleep 300 >/dev/null 2>&1 & setsid sleep 301 >/dev/null 2>&1 </dev/null & echo started",
		);
		expect(started.output).toBe("started\n");
		expect(await processesOf(FIRST_UID)).toBe("");
		const timedOut = await exec("conv-a", "sleep 300", 1_000);
		expect(timedOut.end).toMatchObject({
			type: "exit",
			code: 137,
			timedOut: true,
		});
		expect(await processesOf(FIRST_UID)).toBe("");
	},
	60_000,
);

test.skipIf(!enabled)(
	"the preinstalled tools run without a network",
	async () => {
		const tools = await exec(
			"conv-a",
			"python3 -c 'import numpy, pandas, openpyxl, matplotlib, docx, PIL; print(\"py ok\")' && bun --version && git --version && jq --version && sh -c 'echo sh ok'",
			120_000,
		);
		expect(tools.end).toMatchObject({ code: 0 });
		expect(tools.output).toContain("py ok");
		expect(tools.output).toContain("sh ok");
	},
	180_000,
);

test.skipIf(!enabled)(
	"sweep removes idle workspaces",
	async () => {
		await exec("conv-c", "touch kept-until-swept");
		const sweep = await client.request({ type: "sweep", keepDays: 0 });
		expect(sweep.end).toMatchObject({ type: "ok" });
		expect(
			(sweep.end as { result: { removed: string[] } }).result.removed,
		).toContain("conv-c");
		const left = await docker(
			"exec",
			STDIO_CONTAINER,
			"ls",
			"-A",
			"/roundtable-runner/ws",
		);
		expect(left.stdout).toBe(".state");
	},
	60_000,
);

test.skipIf(!enabled)(
	"on a shared socket directory the bot's account needs the boot token",
	async () => {
		// The directory a sidecar shares with the bot: owned by the bot's account (this test's), 0700.
		const shared = mkdtempSync(join(tmpdir(), "rt-sock-"));
		const run = await docker(
			"run",
			"-d",
			"--name",
			SOCKET_CONTAINER,
			...LOOSE_FLAGS,
			"--tmpfs",
			"/roundtable-runner/ws",
			"--volume",
			`${shared}:/run/roundtable-runner`,
			IMAGE,
		);
		expect(run.code).toBe(0);
		const socket = join(shared, "runner.sock");
		for (let i = 0; i < 100; i++) {
			try {
				statSync(socket);
				break;
			} catch {
				await Bun.sleep(100);
			}
		}
		const tokenFile = join(shared, RUNNER_TOKEN_FILE);
		expect(statSync(tokenFile).uid).toBe(process.getuid?.() ?? -1);
		expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
		const token = readFileSync(tokenFile, "utf8").trim();
		const open = () =>
			new Promise<{ client: Client; close: () => void }>((done) => {
				const conn = connect(socket, () =>
					done({ client: c, close: () => conn.destroy() }),
				);
				const c = frameClient((text) => conn.write(text));
				conn.on("data", (chunk: Buffer) => c.feed(chunk));
			});
		const stranger = await open();
		expect(await stranger.client.hello("not-the-token")).toMatchObject({
			type: "error",
			code: "auth",
		});
		stranger.close();
		const bot = await open();
		expect(await bot.client.hello(token)).toEqual({
			type: "welcome",
			version: 1,
		});
		const peek = await bot.client.request({
			type: "exec",
			conversation: "conv-s",
			command: "cat /run/roundtable-runner/token",
			cwd: workspaceDirOf("conv-s"),
			timeoutMs: 10_000,
			maxOutputBytes: 1024,
		});
		expect(peek.output).not.toContain(token);
		expect(peek.output).toContain("Permission denied");
		// Started without the flags that close them, the server closed the shared directories itself.
		const closed = await bot.client.request({
			type: "exec",
			conversation: "conv-s",
			command: SHARED_WRITES,
			cwd: workspaceDirOf("conv-s"),
			timeoutMs: 30_000,
			maxOutputBytes: 4096,
		});
		expect(closed.output).not.toContain("wrote");
		expect(closed.output).toContain("mq -1 13");
		bot.close();
	},
	120_000,
);
