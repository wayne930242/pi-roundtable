import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError } from "../domain/errors.ts";
import {
	type CommandResult,
	DockerDriver,
	dockerRunArgs,
	runnerContainerName,
	socketDriver,
} from "./runner-drivers.ts";
import { probeRunner } from "./runner-probe.ts";
import { runnerSettings } from "./settings.ts";

const docker = runnerSettings({
	driver: "docker",
	image: "pi-roundtable-runner",
});
if (docker.driver !== "docker") throw new Error("unreachable");

/** A docker CLI that answers each command by its first words, recording every call. */
function fakeDocker(answers: Record<string, Partial<CommandResult>>) {
	const calls: string[] = [];
	const run = async (argv: readonly string[]): Promise<CommandResult> => {
		const line = argv.join(" ");
		calls.push(line);
		const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));
		return { code: 0, stdout: "", stderr: "", ...(key ? answers[key] : {}) };
	};
	return { calls, run };
}

describe("the docker driver", () => {
	test("runs the container with no network, the six capabilities, a read-only root and the limits", () => {
		const args = dockerRunArgs(docker, "rt-runner");
		const pairs = (flag: string) =>
			args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));
		expect(args.slice(0, 3)).toEqual(["docker", "run", "-d"]);
		expect(pairs("--network")).toEqual(["none"]);
		expect(pairs("--cap-drop")).toEqual(["ALL"]);
		expect(pairs("--cap-add")).toEqual([
			"CHOWN",
			"DAC_OVERRIDE",
			"FOWNER",
			"SETUID",
			"SETGID",
			"KILL",
		]);
		expect(pairs("--security-opt")).toEqual(["no-new-privileges"]);
		expect(args).toContain("--read-only");
		// No directory every uid may write: /tmp is root's, and there is no shm.
		expect(pairs("--tmpfs")).toEqual([
			"/tmp:mode=0755",
			"/run/roundtable-runner:mode=0700",
		]);
		expect(pairs("--ipc")).toEqual(["none"]);
		expect(pairs("--volume")).toEqual(["rt-runner-ws:/roundtable-runner/ws"]);
		expect(pairs("--memory")).toEqual(["1024m"]);
		expect(pairs("--cpus")).toEqual(["1"]);
		expect(pairs("--pids-limit")).toEqual(["256"]);
		expect(args.at(-1)).toBe("pi-roundtable-runner");
		expect(args).not.toContain("--privileged");
		expect(args.some((arg) => arg.includes("docker.sock"))).toBe(false);
	});

	test("names one container per data directory unless the setting names it", () => {
		const a = runnerContainerName(docker, "/srv/a");
		expect(a).toMatch(/^roundtable-runner-[0-9a-f]{12}$/);
		expect(runnerContainerName(docker, "/srv/a")).toBe(a);
		expect(runnerContainerName(docker, "/srv/b")).not.toBe(a);
		expect(runnerContainerName({ ...docker, name: "mine" }, "/srv/a")).toBe(
			"mine",
		);
	});

	test("refuses to start without the docker CLI or the image, naming runner.image", async () => {
		const noCli = fakeDocker({
			"docker version": { code: 127, stderr: "spawn docker ENOENT" },
		});
		const error = await new DockerDriver(docker, "/srv/a", noCli.run)
			.check()
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ConfigError);
		expect((error as Error).message).toContain("config runner.image");
		expect((error as Error).message).toContain("not installed");
		const noImage = fakeDocker({
			"docker image inspect": { code: 1, stderr: "Error: No such image" },
		});
		const missing = await new DockerDriver(docker, "/srv/a", noImage.run)
			.check()
			.catch((e: unknown) => e);
		expect(missing).toBeInstanceOf(ConfigError);
		expect((missing as Error).message).toContain(
			"docker build -t pi-roundtable-runner -f node_modules/pi-roundtable/runner/Dockerfile node_modules/pi-roundtable",
		);
		expect(noImage.calls.some((call) => call.startsWith("docker run"))).toBe(
			false,
		);
	});

	test("reuses a container that runs the image, and replaces one that runs another", async () => {
		const name = runnerContainerName(docker, "/srv/a");
		const same = fakeDocker({
			"docker image inspect": { stdout: "sha256:new" },
			"docker container inspect": { stdout: "true sha256:new 1" },
		});
		await new DockerDriver(docker, "/srv/a", same.run).check();
		expect(same.calls.some((call) => call.startsWith("docker run"))).toBe(
			false,
		);
		const stale = fakeDocker({
			"docker image inspect": { stdout: "sha256:new" },
			"docker container inspect": { stdout: "true sha256:old 1" },
		});
		await new DockerDriver(docker, "/srv/a", stale.run).check();
		const order = stale.calls.map((call) =>
			call.split(" ").slice(0, 2).join(" "),
		);
		expect(order.indexOf("docker rm")).toBeLessThan(
			order.indexOf("docker run"),
		);
		expect(stale.calls).toContain(`docker rm -f ${name}`);
		expect(stale.calls).toContain(
			`docker exec ${name} test -S /run/roundtable-runner/runner.sock`,
		);
	});

	test("refuses to touch a container of the runner's name that is not a runner, naming runner.name", async () => {
		const mine = { ...docker, name: "my-database" };
		for (const answer of ["true sha256:old <no value>", "false sha256:new "]) {
			const other = fakeDocker({
				"docker image inspect": { stdout: "sha256:new" },
				"docker container inspect": { stdout: answer },
			});
			const error = await new DockerDriver(mine, "/srv/a", other.run)
				.check()
				.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(ConfigError);
			expect((error as Error).message).toContain("config runner.name");
			expect(
				other.calls.some(
					(call) =>
						call.startsWith("docker rm") || call.startsWith("docker run"),
				),
			).toBe(false);
		}
	});

	test("the doctor's probe looks without starting anything", async () => {
		const stopped = fakeDocker({
			"docker image inspect": { stdout: "sha256:new" },
			"docker container inspect": { code: 1 },
		});
		const reach = await probeRunner(docker, "/srv/a", stopped.run);
		expect(reach).toMatchObject({ reachable: true });
		expect(stopped.calls.some((call) => call.startsWith("docker run"))).toBe(
			false,
		);
		const noImage = fakeDocker({ "docker image inspect": { code: 1 } });
		expect(await probeRunner(docker, "/srv/a", noImage.run)).toMatchObject({
			reachable: false,
		});
	});
});

describe("the socket driver", () => {
	test("waits for the sidecar's socket at start and says when it is not there", async () => {
		const dir = mkdtempSync(join(tmpdir(), "rsock-"));
		try {
			const driver = socketDriver(join(dir, "runner.sock"));
			expect(await driver.ready(0)).toBe(false);
			expect(driver.target).toBe(join(dir, "runner.sock"));
			const settings = runnerSettings({
				driver: "socket",
				socket: join(dir, "runner.sock"),
			});
			expect(await probeRunner(settings, "/srv/a")).toEqual({
				reachable: false,
				reason: `no socket at ${join(dir, "runner.sock")}`,
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
