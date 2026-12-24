import { randomBytes } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { PluginError } from "pi-roundtable";
import {
	browserImageBuildCommand,
	DEFAULT_BROWSER_IMAGE,
} from "./agent-browser-driver.ts";
import { docker, firstLine, requireDocker } from "./docker.ts";

export interface SealedBrowserOptions {
	/** The image to run; default `DEFAULT_BROWSER_IMAGE`, the one the browser worker uses. */
	image?: string;
	/** The Docker CLI; default `docker`. */
	binary?: string;
	/** The user and group the container runs as; default the host process's. Never root. */
	user?: { uid: number; gid: number };
	/** Container memory in MiB; default 1024. */
	memoryMb?: number;
	/** Container CPUs; default 1.5. */
	cpus?: number;
	/** Processes the container may run; default 512. */
	pids?: number;
}

export interface SealedJob {
	/** A private folder, the only thing of the host the container sees: read-only, at `/job`. */
	dir: string;
	/** The file in `dir` that Node runs. Always the host's own code, never a model's. */
	script: string;
	signal: AbortSignal;
	/** At most `SEALED_WALL_MS`, which counts from the start of the container. */
	timeoutMs: number;
	/** The most the script may write to its standard output, which is the answer. */
	maxBytes: number;
}

/**
 * Chromium in a container without any network, for pages nobody should trust: no agent, no model,
 * no proxy, no way out. One run at a time; a run removes its container however it ends.
 */
export interface SealedBrowser {
	/** Throws a `PluginError` that names the fix when Docker or the image is missing. */
	check(): Promise<void>;
	/** Answers with what the script wrote to its standard output; rejects with a `SealedBrowserError`. */
	run(job: SealedJob): Promise<Uint8Array>;
}

/**
 * Why a run gave no answer. `script` is the script's own failure; `timeout` and `output` are its
 * limits; `docker` and `image` mean that nothing of it ran.
 */
export type SealedFailure =
	| "docker"
	| "image"
	| "script"
	| "timeout"
	| "output";
export class SealedBrowserError extends Error {
	override readonly name = "SealedBrowserError";
	constructor(
		readonly reason: SealedFailure,
		message: string,
	) {
		super(message);
	}
}

/**
 * The longest a run may take. Measured on CI's Linux with Chromium 156: runs of three to seven
 * pages, up to twenty frames in one, each a process of its own, took at most 26 s and held at most
 * 496 MB and 215 processes and threads. Each limit is at least twice that.
 */
export const SEALED_WALL_MS = 90_000;
const MEMORY_MB = 1024;
const CPUS = 1.5;
const PIDS = 512;
/** The container ends by itself this long after its limit, for a host that died before it could. */
const LINGER_SECONDS = 5;
const LABEL = "pi-roundtable.sealed";

/**
 * Docker's client gives a container the proxies of its own settings, at times with a password in
 * the address, unless the variable is named here.
 */
const NO_PROXIES = ["HTTP", "HTTPS", "FTP", "ALL", "NO"]
	.map((name) => `${name}_PROXY`)
	.flatMap((name): [string, string][] => [
		["--env", `${name}=`],
		["--env", `${name.toLowerCase()}=`],
	]);

export interface SealedContainerSpec {
	name: string;
	image: string;
	dir: string;
	script: string;
	uid: number;
	gid: number;
	memoryMb: number;
	cpus: number;
	pids: number;
	lifetimeSeconds: number;
}

/** `docker run` arguments of one sealed run. */
export function sealedContainerArgs(spec: SealedContainerSpec): string[] {
	if (
		!/^[a-z0-9][a-z0-9_.-]{0,90}$/.test(spec.name) ||
		!/^[a-z0-9][^\s]*$/i.test(spec.image)
	)
		throw new PluginError(
			"sealed browser: container name or image is not valid.",
		);
	if (![spec.uid, spec.gid].every((id) => Number.isInteger(id) && id > 0))
		throw new PluginError(
			"the sealed browser must run as a non-root user and group: run the host as one, or pass sealedBrowser({ user: { uid, gid } }).",
		);
	if (!isAbsolute(spec.dir) || /[,\n\r]/.test(spec.dir))
		throw new PluginError(
			"sealed browser: the job's folder must be an absolute path.",
		);
	if (!/^[a-z0-9][a-z0-9._-]*$/i.test(spec.script))
		throw new PluginError(
			"sealed browser: the script must be a file of the job's folder.",
		);
	const flags: [string, string][] = [
		["--pull", "never"],
		["--name", spec.name],
		["--label", `${LABEL}=1`],
		["--network", "none"],
		["--cap-drop", "ALL"],
		["--security-opt", "no-new-privileges:true"],
		["--user", `${spec.uid}:${spec.gid}`],
		["--memory", `${spec.memoryMb}m`],
		["--memory-swap", `${spec.memoryMb}m`],
		["--cpus", String(spec.cpus)],
		["--pids-limit", String(spec.pids)],
		["--ulimit", "nofile=1024:1024"],
		["--shm-size", "256m"],
		["--tmpfs", "/tmp:rw,nosuid,nodev,size=512m,mode=1777"],
		[
			"--mount",
			`type=bind,src=${spec.dir},dst=/job,readonly,bind-propagation=rprivate`,
		],
		["--env", "HOME=/tmp"],
		...NO_PROXIES,
		["--workdir", "/tmp"],
		// Not the image's own entrypoint: that one waits for the worker's proxy socket.
		["--entrypoint", "timeout"],
	];
	return [
		"run",
		"--rm",
		"--init",
		"--read-only",
		...flags.flat(),
		spec.image,
		"--signal=KILL",
		String(spec.lifetimeSeconds),
		"node",
		`/job/${spec.script}`,
	];
}

/** Docker's own exit code: the container never started. */
const DOCKER_FAILED = 125;
/** Killed: by the container's own clock, or for want of memory. */
const KILLED = 137;

export function sealedBrowser(
	options: SealedBrowserOptions = {},
): SealedBrowser {
	const binary = options.binary ?? "docker";
	const image = options.image ?? DEFAULT_BROWSER_IMAGE;
	const user = options.user ?? {
		uid: process.getuid?.() ?? 0,
		gid: process.getgid?.() ?? 0,
	};
	const notBuilt = `the browser image ${image} is not built on this machine. Build it once with: ${browserImageBuildCommand(image)}`;
	let last: Promise<unknown> = Promise.resolve();

	const argsOf = (name: string, dir: string, job: SealedJob, wall: number) =>
		sealedContainerArgs({
			name,
			image,
			dir,
			script: job.script,
			...user,
			memoryMb: options.memoryMb ?? MEMORY_MB,
			cpus: options.cpus ?? CPUS,
			pids: options.pids ?? PIDS,
			lifetimeSeconds: Math.ceil(wall / 1000) + LINGER_SECONDS,
		});

	async function start(job: SealedJob): Promise<Uint8Array> {
		job.signal.throwIfAborted();
		const dir = realpathSync(job.dir);
		const wall = Math.min(job.timeoutMs, SEALED_WALL_MS);
		const name = `pi-roundtable-sealed-${randomBytes(6).toString("hex")}`;
		const args = argsOf(name, dir, job, wall);
		if (!existsSync(join(dir, job.script)))
			throw new Error(
				`sealed browser: there is no ${job.script} in the job's folder.`,
			);
		const clock = AbortSignal.timeout(wall);
		try {
			const result = await docker(binary, args, {
				signal: AbortSignal.any([job.signal, clock]),
				maxBytes: job.maxBytes,
			});
			// Cutting the output kills the client, so this comes before the exit code.
			if (result.truncated)
				throw new SealedBrowserError(
					"output",
					`the sealed run wrote more than ${job.maxBytes} bytes.`,
				);
			if (result.code === 0) return result.stdout;
			throw failureOf(result.code, result.stderr);
		} catch (error) {
			if (clock.aborted && !job.signal.aborted && error === clock.reason)
				throw new SealedBrowserError(
					"timeout",
					`the sealed run did not finish within ${wall} ms.`,
				);
			if (error instanceof SealedBrowserError || job.signal.aborted)
				throw error;
			// The client itself could not be started.
			throw new SealedBrowserError(
				"docker",
				`\`${binary}\` could not run: ${error}`,
			);
		} finally {
			await remove(name, clock.aborted || job.signal.aborted);
		}
	}

	function failureOf(code: number, stderr: string): SealedBrowserError {
		if (code === DOCKER_FAILED)
			return /image/i.test(stderr)
				? new SealedBrowserError("image", notBuilt)
				: new SealedBrowserError(
						"docker",
						`the sealed browser did not start: ${firstLine(stderr)}`,
					);
		if (code === KILLED)
			return new SealedBrowserError(
				"timeout",
				"the sealed run was killed: it ran past its time or its memory.",
			);
		return new SealedBrowserError(
			"script",
			`the sealed run failed (exit ${code}): ${stderr.trim().slice(-2_000)}`,
		);
	}

	/** `--rm` removes a container that ended; this one may still run, or never have started. */
	async function remove(name: string, interrupted: boolean): Promise<void> {
		const attempt = () =>
			docker(binary, ["rm", "--force", name], { timeoutMs: 20_000 }).then(
				(result) => (result.code === 0 ? "" : firstLine(result.stderr)),
				(error: unknown) => firstLine(String(error)),
			);
		let failed = await attempt();
		if (interrupted && /no such container/i.test(failed)) {
			// The client was killed while the daemon still made the container.
			await Bun.sleep(1_000);
			failed = await attempt();
		}
		if (failed && !/no such container|already in progress/i.test(failed))
			throw new SealedBrowserError(
				"docker",
				`the container ${name} was not removed (${failed}); remove it with \`${binary} rm --force ${name}\`.`,
			);
	}

	return {
		async check() {
			await requireDocker(binary, {
				what: "the sealed browser",
				option: "sealedBrowser({ binary })",
			});
			if (user.uid <= 0 || user.gid <= 0)
				throw new PluginError(
					"the sealed browser must run as a non-root user: run the host as one, or pass sealedBrowser({ user: { uid, gid } }).",
				);
			const found = await docker(
				binary,
				["image", "inspect", image, "--format", "{{.Id}}"],
				{ timeoutMs: 15_000 },
			);
			if (found.code !== 0) throw new PluginError(notBuilt);
		},

		run(job) {
			const before = last;
			const work = (async () => {
				await waitFor(before, job.signal);
				return start(job);
			})();
			// The next run waits for this one's end and for all before it, not for its success.
			last = Promise.allSettled([before, work]);
			return work;
		},
	};
}

/** Waits for the run before, or rejects as soon as the signal aborts. */
async function waitFor(before: Promise<unknown>, signal: AbortSignal) {
	signal.throwIfAborted();
	let forward = () => {};
	const aborted = new Promise<never>((_resolve, reject) => {
		forward = () => reject(signal.reason);
		signal.addEventListener("abort", forward, { once: true });
	});
	try {
		await Promise.race([before, aborted]);
	} finally {
		signal.removeEventListener("abort", forward);
	}
}
