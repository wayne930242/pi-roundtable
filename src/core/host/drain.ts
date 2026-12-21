import { DRAIN_LIMIT_MS } from "../config/config-schema.ts";
import { ABORT_GRACE_MS } from "../config/limits.ts";
import type { Logger } from "../kernel/log.ts";
import type { Service } from "../plugin-api/plugin.ts";

export interface DrainOptions {
	/** What still runs or waits, one entry per piece of work; empty when idle. */
	busy: () => string[];
	/** The most the drain waits for running work; DRAIN_LIMIT_MS by default. */
	limitMs?: number;
	/** How often it looks again; one second by default. */
	intervalMs?: number;
	/** The most time left for work to finish or clean up after the limit; ABORT_GRACE_MS by default. */
	abortGraceMs?: number;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
}

/**
 * Waits until nothing runs or waits, checking every interval, for at most the limit. Returns what
 * was still busy when the limit ran out, or an empty list once idle. It only waits: the host stops
 * work from starting before it calls this, and a caller that does not must expect work that
 * arrives meanwhile to be waited for too.
 */
export async function waitUntilIdle(options: DrainOptions): Promise<string[]> {
	const {
		busy,
		limitMs = DRAIN_LIMIT_MS,
		intervalMs = 1_000,
		sleep = (ms) => Bun.sleep(ms),
		now = Date.now,
	} = options;
	const deadline = now() + limitMs;
	for (;;) {
		const left = busy();
		if (left.length === 0) return [];
		if (now() >= deadline) return left;
		await sleep(intervalMs);
	}
}

/**
 * Waits up to the limit, then calls `abort` if work remains. A true result requests the abort
 * grace to finish or clean up. Returns what was busy at the limit, even if it finished during
 * the grace period, so the caller can hand it over as cut short.
 */
export async function drainWork(
	options: DrainOptions & { abort: (left: string[]) => boolean },
): Promise<string[]> {
	const { abort, abortGraceMs = ABORT_GRACE_MS, ...waiting } = options;
	const left = await waitUntilIdle(waiting);
	if (left.length === 0) return left;
	if (abort(left)) await waitUntilIdle({ ...waiting, limitMs: abortGraceMs });
	return left;
}

/** Tells each service the drain begins, as `Service.beginDrain` says; a failure is logged and the rest are still told. */
export function beginServicesDrain(
	services: readonly Pick<Service, "name" | "beginDrain">[],
	logger: Logger,
): void {
	for (const service of services) {
		try {
			service.beginDrain?.();
		} catch (error) {
			logger.error(
				{ service: service.name, err: error },
				"the service could not be told the drain begins",
			);
		}
	}
}

/**
 * Tells each service that still has work to stop it, as `Service.abort` says; a failure is
 * logged and the rest are still told. Returns whether any service requested the abort grace.
 */
export function abortServices(
	services: readonly Pick<Service, "name" | "busy" | "abort">[],
	logger: Logger,
): boolean {
	let told = false;
	for (const service of services) {
		if (!service.abort || !service.busy?.().length) continue;
		try {
			const aborted = service.abort();
			logger.warn(
				{ service: service.name, told: aborted },
				"stopping the work",
			);
			told ||= aborted;
		} catch (error) {
			logger.error(
				{ service: service.name, err: error },
				"the work could not be stopped",
			);
		}
	}
	return told;
}

/**
 * Tells each channel's running turn to stop, as the owner's stop does; a failure is logged and the
 * rest are still told. Whether any turn was running to be told.
 */
export function stopTurns(
	channels: readonly string[],
	stop: (channel: string) => boolean,
	logger: Logger,
): boolean {
	let stopped = false;
	for (const channel of new Set(channels)) {
		try {
			const told = stop(channel);
			logger.warn({ channel, told }, "stopping the turn");
			stopped ||= told;
		} catch (error) {
			logger.error({ channel, err: error }, "the turn could not be stopped");
		}
	}
	return stopped;
}
