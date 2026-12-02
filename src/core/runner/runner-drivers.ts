import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { dirname, join, resolve } from "node:path";
import { ConfigError } from "../domain/errors.ts";
import {
	RUNNER_SOCKET,
	RUNNER_TOKEN_FILE,
	RUNNER_WORKSPACES,
} from "./protocol.ts";
import type { RunnerDriver, RunnerStream } from "./runner-client.ts";
import { RunnerError } from "./runner-port.ts";
import { RUNNER_DOCKER_DEFAULTS, type RunnerSettings } from "./settings.ts";

/** A socket as a runner stream. */
export function socketStream(socket: Socket): RunnerStream {
	return {
		write: (text) => void socket.write(text),
		end: () => void socket.end(),
		onData: (listener) => void socket.on("data", listener),
		onClose: (listener) => {
			let reason: string | undefined;
			socket.on("error", (error) => {
				reason = error.message;
			});
			socket.once("close", () => listener(reason));
		},
	};
}

/** A child process's stdin and stdout as a runner stream; its stderr says why it ended. */
export function processStream(child: ChildProcess): RunnerStream {
	let stderr = "";
	child.stderr?.on("data", (chunk: Buffer) => {
		if (stderr.length < 4096) stderr += chunk.toString();
	});
	child.stdin?.on("error", () => undefined);
	return {
		write: (text) => void child.stdin?.write(text),
		end: () => {
			child.stdin?.end();
			child.kill();
		},
		onData: (listener) => void child.stdout?.on("data", listener),
		onClose: (listener) => {
			child.once("error", (error) => {
				stderr ||= error.message;
			});
			child.once("close", (code) =>
				listener(
					stderr.trim() || `the runner's relay exited with code ${code ?? "?"}`,
				),
			);
		},
	};
}

/** How long the socket driver waits at start for the sidecar's socket, and the docker driver for its container. */
export const RUNNER_START_WAIT_MS = 30_000;

/** The sidecar driver: the runner's unix socket, and the per-boot token beside it. */
export function socketDriver(
	socket: string,
): RunnerDriver & { ready(waitMs?: number): Promise<boolean> } {
	const tokenFile = join(dirname(socket), RUNNER_TOKEN_FILE);
	return {
		target: socket,
		connect: async () => {
			// Read on each connect, so a runner restarted with a new token is picked up.
			const token = (await readFile(tokenFile, "utf8")).trim();
			const stream = await new Promise<Socket>((done, fail) => {
				const opened = connect(socket);
				opened.once("connect", () => {
					opened.off("error", fail);
					done(opened);
				});
				opened.once("error", fail);
			});
			return { stream: socketStream(stream), token };
		},
		ready: async (waitMs = RUNNER_START_WAIT_MS) => {
			const until = Date.now() + waitMs;
			for (;;) {
				const found = await stat(socket).then(
					(info) => info.isSocket(),
					() => false,
				);
				if (found || Date.now() >= until) return found;
				await Bun.sleep(250);
			}
		},
	};
}

/** What a command printed and how it ended. */
export interface CommandResult {
	code: number;
	stdout: string;
	stderr: string;
}

/** Runs a command to its end; the docker driver's way to call the docker CLI. */
export type CommandRun = (argv: readonly string[]) => Promise<CommandResult>;

export const runCommand: CommandRun = (argv) => {
	const [command, ...args] = argv;
	return new Promise((done) => {
		const child = spawn(command ?? "false", args, {
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		child.once("error", (error) =>
			done({ code: 127, stdout, stderr: stderr || error.message }),
		);
		child.once("close", (code) =>
			done({ code: code ?? 128, stdout: stdout.trim(), stderr: stderr.trim() }),
		);
	});
};

/** The container's name: the setting's, else one per data directory. */
export function runnerContainerName(
	settings: Extract<RunnerSettings, { driver: "docker" }>,
	dataDir: string,
): string {
	if (settings.name) return settings.name;
	const digest = createHash("sha256").update(resolve(dataDir)).digest("hex");
	return `roundtable-runner-${digest.slice(0, 12)}`;
}

/** The label that marks a container as a runner this host may replace. */
export const RUNNER_LABEL = "pi-roundtable.runner";

/**
 * The isolation every runner container needs, a sidecar's as well: no network, the six
 * capabilities the server needs and no other, no new privileges, a read-only root, and no
 * directory every uid may write, where one conversation could leave a file for another: `/tmp` is
 * root's (each conversation's TMPDIR is its own `.tmp`), and `--ipc none` mounts no `/dev/shm`, so
 * POSIX shared memory, and Python multiprocessing's locks with it, is not there. The server itself
 * makes the message queue root (`/dev/mqueue`) root's at start, which no flag can, and refuses to
 * start while `/tmp` or `/dev/shm` stays writable by every uid.
 */
export function runnerIsolationArgs(): string[] {
	return [
		"--network",
		"none",
		"--cap-drop",
		"ALL",
		...["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID", "KILL"].flatMap(
			(cap) => ["--cap-add", cap],
		),
		"--security-opt",
		"no-new-privileges",
		"--read-only",
		"--tmpfs",
		"/tmp:mode=0755",
		"--ipc",
		"none",
	];
}

/**
 * `docker run`'s arguments for the runner: `runnerIsolationArgs`, a tmpfs for the socket
 * directory, the workspaces in a named volume, and the memory, CPU and process limits.
 */
export function dockerRunArgs(
	settings: Extract<RunnerSettings, { driver: "docker" }>,
	name: string,
): string[] {
	const memoryMb = settings.memoryMb ?? RUNNER_DOCKER_DEFAULTS.memoryMb;
	const cpus = settings.cpus ?? RUNNER_DOCKER_DEFAULTS.cpus;
	const pids = settings.pids ?? RUNNER_DOCKER_DEFAULTS.pids;
	return [
		"docker",
		"run",
		"-d",
		"--name",
		name,
		"--label",
		`${RUNNER_LABEL}=1`,
		...runnerIsolationArgs(),
		"--tmpfs",
		`${dirname(RUNNER_SOCKET)}:mode=0700`,
		"--volume",
		`${name}-ws:${RUNNER_WORKSPACES}`,
		"--memory",
		`${memoryMb}m`,
		"--cpus",
		String(cpus),
		"--pids-limit",
		String(pids),
		settings.image,
	];
}

const short = (result: CommandResult) =>
	(result.stderr || result.stdout).split("\n")[0] ?? "";

/**
 * The plain-host driver: a container the host runs itself, reached through one `docker exec -i
 * <container> roundtable-runner serve --stdio` per stream. Docker access is the authentication, so
 * no token or socket crosses into the host, which also works with Docker Desktop.
 */
export class DockerDriver implements RunnerDriver {
	readonly target: string;
	readonly name: string;
	readonly #settings: Extract<RunnerSettings, { driver: "docker" }>;
	readonly #run: CommandRun;
	readonly #spawn: (argv: readonly string[]) => ChildProcess;
	#ensuring: Promise<void> | undefined;

	constructor(
		settings: Extract<RunnerSettings, { driver: "docker" }>,
		dataDir: string,
		run: CommandRun = runCommand,
		spawnRelay: (argv: readonly string[]) => ChildProcess = ([cmd, ...args]) =>
			spawn(cmd ?? "docker", args, { stdio: ["pipe", "pipe", "pipe"] }),
	) {
		this.#settings = settings;
		this.target = settings.image;
		this.name = runnerContainerName(settings, dataDir);
		this.#run = run;
		this.#spawn = spawnRelay;
	}

	/** Refuses to start without the docker CLI or the image, naming `runner.image`; then starts the container. */
	async check(): Promise<void> {
		await this.installed();
		await this.ensure();
	}

	/** Throws a ConfigError naming `runner.image` without the docker CLI or the image. */
	async installed(): Promise<void> {
		const version = await this.#run([
			"docker",
			"version",
			"--format",
			"{{.Client.Version}}",
		]);
		if (version.code === 127)
			throw new ConfigError(
				`config runner.image: the docker driver runs ${this.#settings.image} with the docker CLI, which is not installed (${short(version)}). Install Docker, or use driver: "socket" with a runner sidecar.`,
			);
		await this.#imageId();
	}

	/** Whether the container runs the image now, and is a runner; changes nothing. */
	async running(): Promise<boolean> {
		const found = await this.#container();
		return (
			found?.running === true &&
			found.runner &&
			found.image === (await this.#imageId())
		);
	}

	async #container(): Promise<
		{ running: boolean; image: string; runner: boolean } | undefined
	> {
		const found = await this.#run([
			"docker",
			"container",
			"inspect",
			"--format",
			`{{.State.Running}} {{.Image}} {{index .Config.Labels "${RUNNER_LABEL}"}}`,
			this.name,
		]);
		if (found.code !== 0) return undefined;
		const [running, image = "", label = ""] = found.stdout.trim().split(" ");
		return { running: running === "true", image, runner: label === "1" };
	}

	async #imageId(): Promise<string> {
		const image = await this.#run([
			"docker",
			"image",
			"inspect",
			"--format",
			"{{.Id}}",
			this.#settings.image,
		]);
		if (image.code !== 0 || image.stdout === "")
			throw new ConfigError(
				`config runner.image: the image ${this.#settings.image} is not there (${short(image)}). Build it with \`docker build -t ${this.#settings.image} -f node_modules/pi-roundtable/runner/Dockerfile node_modules/pi-roundtable\`.`,
			);
		return image.stdout;
	}

	/** Runs the container unless one of its name runs the image; one at a time. */
	ensure(): Promise<void> {
		this.#ensuring ??= this.#ensure().finally(() => {
			this.#ensuring = undefined;
		});
		return this.#ensuring;
	}

	async #ensure(): Promise<void> {
		const image = await this.#imageId();
		const found = await this.#container();
		if (found) {
			// Only a container this host started as its runner is reused or replaced.
			if (!found.runner)
				throw new ConfigError(
					`config runner.name: a container named ${this.name} is there and is not a runner (it has no label ${RUNNER_LABEL}=1), so it is neither used nor removed. Name another container in runner.name, or remove that one yourself.`,
				);
			if (found.running && found.image === image) return;
			await this.#run(["docker", "rm", "-f", this.name]);
		}
		const started = await this.#run(dockerRunArgs(this.#settings, this.name));
		if (started.code !== 0)
			throw new RunnerError(
				"unreachable",
				`the runner is not reachable: docker run ${this.name} failed (${short(started)})`,
			);
		// The server writes its token and then listens; the relay needs both.
		const until = Date.now() + RUNNER_START_WAIT_MS;
		while (Date.now() < until) {
			const ready = await this.#run([
				"docker",
				"exec",
				this.name,
				"test",
				"-S",
				RUNNER_SOCKET,
			]);
			if (ready.code === 0) return;
			await Bun.sleep(200);
		}
		throw new RunnerError(
			"unreachable",
			`the runner is not reachable: container ${this.name} did not open its socket`,
		);
	}

	async connect(): Promise<{ stream: RunnerStream }> {
		await this.ensure();
		const child = this.#spawn([
			"docker",
			"exec",
			"-i",
			this.name,
			"roundtable-runner",
			"serve",
			"--stdio",
		]);
		return { stream: processStream(child) };
	}
}
