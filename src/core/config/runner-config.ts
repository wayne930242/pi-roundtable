import { isAbsolute } from "node:path";
import { ConfigError } from "../domain/errors.ts";
import { TIERS } from "../identity/speakers.ts";
import { RUNNER_CEILINGS } from "../runner/protocol.ts";
import type { RunnerConfig } from "../runner/settings.ts";
import {
	type Field,
	guarded,
	integer,
	number,
	oneOf,
	optional,
	shape,
} from "./schema.ts";

/** What every driver's `runner` setting may say of the limits. */
const limits = {
	commandTimeoutMs: optional(integer(1_000, RUNNER_CEILINGS.commandTimeoutMs)),
	maxOutputBytes: optional(integer(1_024, RUNNER_CEILINGS.maxOutputBytes)),
	maxFileBytes: optional(integer(1_024, RUNNER_CEILINGS.maxFileBytes)),
	keepDays: optional(integer(1, 3_650)),
	minTier: optional(oneOf(...TIERS)),
};

/** An image reference docker takes as one argument; never one that reads as an option. */
const image = guarded(
	"an image name, such as pi-roundtable-runner or registry/name:tag",
	(value): value is string =>
		typeof value === "string" && /^[A-Za-z0-9][\w./:@-]*$/.test(value),
);

/** A container name as docker accepts it. */
const containerName = guarded(
	"a container name of letters, digits, _ . and -",
	(value): value is string =>
		typeof value === "string" && /^[A-Za-z0-9][\w.-]{0,127}$/.test(value),
);

const absolutePath = guarded(
	"an absolute path",
	(value): value is string =>
		typeof value === "string" && value !== "" && isAbsolute(value),
);

const docker = shape({
	driver: oneOf("docker" as const),
	image,
	name: optional(containerName),
	memoryMb: optional(integer(64, 1_048_576)),
	cpus: optional(number(0.1, 1_024)),
	pids: optional(integer(16, 4_194_304)),
	...limits,
});

const socket = shape({
	driver: oneOf("socket" as const),
	socket: absolutePath,
	...limits,
});

const DESCRIBE =
	'{ driver: "docker", image } or { driver: "socket", socket }, with optional limits';

/** The `runner` setting: a container the host runs, or a sidecar's socket; see `RunnerConfig`. */
export const runnerField: Field<RunnerConfig> = {
	describe: DESCRIBE,
	check: (value, path) => {
		const driver =
			typeof value === "object" && value !== null && !Array.isArray(value)
				? (value as { driver?: unknown }).driver
				: undefined;
		if (driver === "docker") return docker.check(value, path);
		if (driver === "socket") return socket.check(value, path);
		if (driver === undefined && (typeof value !== "object" || value === null))
			return guarded(DESCRIBE, (_): _ is never => false).check(value, path);
		throw new ConfigError(
			`config ${path}.driver: expected "docker" or "socket", got ${JSON.stringify(driver) ?? "nothing"}. Fix the value in roundtable.config.ts.`,
		);
	},
};
