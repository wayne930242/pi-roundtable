import { AgentError } from "../domain/errors.ts";
import type { Logger } from "../kernel/log.ts";
import type {
	HelperJob,
	HelperKind,
	HelperRun,
} from "../plugin-api/helper-kind.ts";
import { ToolRefusal } from "../plugin-api/tool-turn.ts";

// Start only inserts or looks up the job (a few statements); its work belongs in report.
const START_MS = 4_000;
const STOP_MS = 750;
export const failedReport = { ok: false, text: "The helper failed." };
export class HelperStartTimeout extends AgentError {}

/** A broken plugin must not interrupt the rest of archive or hold a cancelled task open. */
export async function stopRun(run: HelperRun, id: string, logger: Logger) {
	const limit = Promise.withResolvers<void>();
	const timer = setTimeout(
		() => limit.reject(new Error("stop timed out")),
		STOP_MS,
	);
	try {
		await Promise.race([run.stop(), limit.promise]);
	} catch (err) {
		logger.warn({ id, err }, "helper stop failed");
	} finally {
		clearTimeout(timer);
	}
}

/** Normalize the plugin boundary for both rooms and tasks, including runs that arrive too late. */
export async function startKind(
	kind: HelperKind,
	job: HelperJob,
	logger: Logger,
	signal: AbortSignal,
): Promise<HelperRun> {
	const id = job.id;
	const limit = Promise.withResolvers<never>();
	const cancel = () =>
		limit.reject(new AgentError("That helper is unavailable in this turn."));
	if (signal.aborted)
		throw new AgentError("That helper is unavailable in this turn.");
	signal.addEventListener("abort", cancel, { once: true });
	const timer = setTimeout(
		() =>
			limit.reject(new HelperStartTimeout("The helper did not start in time.")),
		START_MS,
	);
	try {
		const started = kind.start(job).then((run) => ({
			report: run.report.catch((err: unknown) => {
				logger.error({ id, err }, "helper report failed");
				return failedReport;
			}),
			stop: () => run.stop(),
		}));
		try {
			return await Promise.race([started, limit.promise]);
		} catch (error) {
			void started.then(
				(run) => stopRun(run, id, logger),
				() => {},
			);
			throw error;
		}
	} catch (error) {
		if (error instanceof ToolRefusal) throw new AgentError(error.message);
		logger.warn({ id, err: error }, "helper start failed");
		throw error;
	} finally {
		signal.removeEventListener("abort", cancel);
		clearTimeout(timer);
	}
}
