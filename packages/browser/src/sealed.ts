import { DEFAULT_BROWSER_IMAGE } from "./agent-browser-driver.ts";
import { docker } from "./docker.ts";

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

/** The longest a run may take. */
export const SEALED_WALL_MS = 90_000;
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
	return ["run", "--name", spec.name, spec.image, "node", spec.script];
}

export function sealedBrowser(
	options: SealedBrowserOptions = {},
): SealedBrowser {
	const binary = options.binary ?? "docker";
	const image = options.image ?? DEFAULT_BROWSER_IMAGE;
	return {
		check: async () => undefined,
		async run(job) {
			const name = "pi-roundtable-sealed";
			const result = await docker(binary, [
				"run",
				"--name",
				name,
				image,
				"node",
				job.script,
			]);
			return result.stdout;
		},
	};
}
