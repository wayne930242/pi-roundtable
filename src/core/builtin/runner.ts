import { ConfigError } from "../domain/errors.ts";
import type { Logger } from "../kernel/log.ts";
import type { RoundtablePlugin, Service } from "../plugin-api/plugin.ts";
import { RunnerClient, type RunnerDriver } from "../runner/runner-client.ts";
import { DockerDriver, socketDriver } from "../runner/runner-drivers.ts";
import { runnerShellRule } from "../runner/runner-holds.ts";
import { RUNNER } from "../runner/runner-port.ts";
import type { RunnerSettings } from "../runner/settings.ts";

/** The name of the runner's plugin. */
export const RUNNER_PLUGIN = "runner";

/** The wait between two sweeps of idle workspaces. */
export const RUNNER_SWEEP_EVERY_MS = 24 * 60 * 60_000;

/** A driver and what it checks before the host starts. */
export interface RunnerStart {
	driver: RunnerDriver;
	/**
	 * Throws a ConfigError when the host must not start, as the docker driver does without the
	 * docker CLI or the image; a runner that is only not up yet is logged and the host starts.
	 */
	check(logger: Logger): Promise<void>;
}

/** The configured driver: the docker CLI's container, or a sidecar's socket. */
export function runnerStart(
	settings: RunnerSettings,
	dataDir: string,
): RunnerStart {
	if (settings.driver === "docker") {
		const driver = new DockerDriver(settings, dataDir);
		return { driver, check: () => driver.check() };
	}
	const driver = socketDriver(settings.socket);
	return {
		driver,
		check: async (logger) => {
			// The two containers start in either order: a missing socket is waited for, then logged.
			if (!(await driver.ready()))
				logger.error(
					{ socket: settings.socket },
					"the runner's socket is not there; the runner's tools fail until it is",
				);
		},
	};
}

export interface RunnerPluginOptions {
	/** The data directory, which names the docker driver's container. */
	dataDir: string;
	/** The driver for the host's `env.runner`; default `runnerStart`, a test hands its own. */
	start?: (settings: RunnerSettings) => RunnerStart;
}

/**
 * The runner, provided as `RUNNER` for the runtime's sessions, from the host's `env.runner`. At
 * start it checks the driver (a docker host without the CLI or the image stops with a
 * ConfigError naming `runner.image`), then removes the workspaces idle for `keepDays`, and again
 * once a day. It links the `runner-shell` hold rule, which judges only the calls of sessions the
 * runner serves.
 */
export function runnerPlugin(options: RunnerPluginOptions): RoundtablePlugin {
	return {
		name: RUNNER_PLUGIN,
		provides: [RUNNER],
		setup: ({ env, logger, services }) => {
			const settings = env.runner;
			if (!settings)
				throw new ConfigError(
					"the runner plugin needs the host's runner setting (environment.runner); set runner in the configuration, or leave the plugin out.",
				);
			const start = (options.start ?? ((s) => runnerStart(s, options.dataDir)))(
				settings,
			);
			const client = new RunnerClient(start.driver);
			services.provide(RUNNER, client);
			return {
				holdRules: [runnerShellRule],
				services: [runnerService(client, start, settings, logger)],
			};
		},
	};
}

function runnerService(
	client: RunnerClient,
	start: RunnerStart,
	settings: RunnerSettings,
	logger: Logger,
): Service {
	let timer: ReturnType<typeof setInterval> | undefined;
	let sweeping: Promise<void> | undefined;
	const sweep = (): Promise<void> => {
		sweeping ??= client
			.sweep(settings.keepDays)
			.then(
				(removed) => {
					if (removed.length > 0)
						logger.info(
							{ removed: removed.length, keepDays: settings.keepDays },
							"idle runner workspaces removed",
						);
				},
				(error: unknown) =>
					logger.warn({ err: error }, "idle runner workspaces not swept"),
			)
			.finally(() => {
				sweeping = undefined;
			});
		return sweeping;
	};
	return {
		name: "runner",
		start: async () => {
			await start.check(logger);
			try {
				const { version } = await client.ping();
				logger.info(
					{ driver: settings.driver, target: client.target, version },
					"runner reachable",
				);
			} catch (error) {
				logger.error(
					{ driver: settings.driver, target: client.target, err: error },
					"the runner is not reachable; its tools fail until it is",
				);
			}
			void sweep();
			timer = setInterval(() => void sweep(), RUNNER_SWEEP_EVERY_MS);
		},
		stop: async () => {
			clearInterval(timer);
			timer = undefined;
			await sweeping;
			client.end();
		},
	};
}
