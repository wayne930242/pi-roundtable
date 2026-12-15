import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { PiAgentRuntimeOptions } from "./runtime-types.ts";

// Extension cleanup must not block the queue indefinitely, especially after a forced abort.
const SHUTDOWN_LIMIT_MS = 1_000;

/** Pi's bare dispose invalidates extensions without asking them to stop their own resources. */
export async function disposeTaskSession(
	session: AgentSession,
	{
		logger,
		turnAbortGraceMs,
	}: Pick<PiAgentRuntimeOptions, "logger" | "turnAbortGraceMs">,
): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const runner = session.extensionRunner;
		if (runner.hasHandlers("session_shutdown")) {
			const limit = Math.min(
				turnAbortGraceMs ?? SHUTDOWN_LIMIT_MS,
				SHUTDOWN_LIMIT_MS,
			);
			await Promise.race([
				runner.emit({ type: "session_shutdown", reason: "quit" }),
				new Promise<void>((resolve) => {
					timer = setTimeout(() => {
						logger.warn({ limit }, "task session extension shutdown timed out");
						resolve();
					}, limit);
				}),
			]);
		}
	} catch (error) {
		logger.warn({ err: error }, "task session extension shutdown failed");
	} finally {
		clearTimeout(timer);
		try {
			session.dispose();
		} catch (error) {
			logger.warn({ err: error }, "task session cleanup failed");
		}
	}
}
