import {
	probeRunner,
	type RunnerReach,
} from "../../core/runner/runner-probe.ts";
import type { RunnerSettings } from "../../core/runner/settings.ts";
import type { Project } from "../project.ts";
import { fail, ok, type Result, skipped } from "../report.ts";

/** Looks for the configured runner without starting it; a test hands a stand-in. */
export type RunnerProbe = (
	settings: RunnerSettings,
	dataDir: string,
) => Promise<RunnerReach>;

/**
 * Where multi-user conversations' shell and file tools run: the runner's driver, its image or
 * socket, and whether it answers; without `runner` they run as before.
 */
export async function checkRunner(
	project: Project,
	probe: RunnerProbe = probeRunner,
): Promise<Result> {
	const assembled = await project.assembled();
	if (!assembled.ok) return skipped("the configuration is not valid yet");
	const { runner, dataDir } = assembled.value.config;
	if (!runner)
		return ok(
			"none; shell and file tools run on the host as agentServer says. Set runner to run every conversation but the owner's own in a container",
		);
	const where =
		runner.driver === "docker"
			? `docker, image ${runner.image}`
			: `socket ${runner.socket}`;
	const reach = await probe(runner, dataDir);
	if (reach.reachable)
		return ok(
			`${where}: reachable (${reach.detail}); minTier ${runner.minTier}`,
		);
	return fail(
		`${where}: not reachable (${reach.reason})`,
		runner.driver === "docker"
			? `Install Docker and build the image: docker build -t ${runner.image} -f node_modules/pi-roundtable/runner/Dockerfile node_modules/pi-roundtable`
			: "Start the runner sidecar, which listens on that socket and writes its token beside it, in a directory only the bot's account may enter.",
	);
}
