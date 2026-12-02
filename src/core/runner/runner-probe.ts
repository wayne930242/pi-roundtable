import { RunnerClient } from "./runner-client.ts";
import {
	type CommandRun,
	DockerDriver,
	runCommand,
	socketDriver,
} from "./runner-drivers.ts";
import type { RunnerSettings } from "./settings.ts";

/** Whether the host reaches its runner, and what it found. */
export type RunnerReach =
	| { reachable: true; detail: string }
	| { reachable: false; reason: string };

async function ping(client: RunnerClient): Promise<RunnerReach> {
	try {
		const { version } = await client.ping();
		return { reachable: true, detail: `protocol ${version}` };
	} catch (error) {
		return { reachable: false, reason: (error as Error).message };
	} finally {
		client.end();
	}
}

/**
 * Looks for the runner without starting it, for `roundtable doctor`: the docker CLI, the image,
 * and the container if it runs, or the sidecar's socket; a runner found is pinged.
 */
export async function probeRunner(
	settings: RunnerSettings,
	dataDir: string,
	run: CommandRun = runCommand,
): Promise<RunnerReach> {
	if (settings.driver === "docker") {
		const driver = new DockerDriver(settings, dataDir, run);
		try {
			await driver.installed();
		} catch (error) {
			return { reachable: false, reason: (error as Error).message };
		}
		if (!(await driver.running()))
			return {
				reachable: true,
				detail: `the image is there; container ${driver.name} starts with the bot`,
			};
		return ping(new RunnerClient(driver));
	}
	const driver = socketDriver(settings.socket);
	if (!(await driver.ready(0)))
		return { reachable: false, reason: `no socket at ${settings.socket}` };
	return ping(new RunnerClient(driver));
}
