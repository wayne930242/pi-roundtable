import type { TurnResult } from "../domain/conversation.ts";
import type { TurnProgress } from "../domain/progress.ts";
import type { CommitTaskReply } from "../domain/task-history.ts";
import { isTurnNotStarted } from "../domain/task-turn-guard.ts";
import { TurnTimeoutError } from "../domain/turn-timeout.ts";
import type { Logger } from "../kernel/log.ts";
import type { TaskTurnLease } from "../plugin-api/task-conversation.ts";

type Activity = Parameters<TaskTurnLease["update"]>[1];
type Outcome = Parameters<TaskTurnLease["finish"]>[1];

const failureOf = (error: unknown) =>
	error instanceof TurnTimeoutError ? "timeout" : undefined;

/** Own one lease for one turn. A superseded turn must not deliver its answer. */
export async function withTaskRunStatus(
	lease: TaskTurnLease,
	logger: Logger,
	run: (progress: (event: TurnProgress) => void) => Promise<TurnResult>,
	held: () => Promise<boolean>,
	commit?: CommitTaskReply,
): Promise<TurnResult | undefined> {
	const tools = new Set<string>();
	let sequence = 0;
	let activity: Activity = "running";
	let closed = false;

	// Progress is advisory. Never make Stop or the final write wait on a slow update.
	async function report(index: number, label: Activity) {
		try {
			await lease.update(index, label);
		} catch {
			logger.warn("task progress not saved");
		}
	}
	function progress(event: TurnProgress) {
		if (closed) return;
		if (event.type === "tool_start") tools.add(event.id);
		if (event.type === "tool_end" && !tools.delete(event.id)) return;
		const next = tools.size
			? "using-tool"
			: event.type === "text"
				? "writing"
				: "running";
		if (activity === next) return;
		activity = next;
		void report(++sequence, next);
	}

	let result: TurnResult;
	let outcome: Outcome;
	let failure: ReturnType<typeof failureOf>;
	try {
		result = await run(progress);
		closed = true;
		if (result.ok) {
			outcome = (await held()) ? "waiting" : "idle";
			if (commit) {
				await commit(result, { lease, sequence: ++sequence, status: outcome });
				return result;
			}
		} else {
			outcome = result.stopped ? "stopped" : "blocked";
			if (!result.stopped) failure = failureOf(result.error);
		}
	} catch (error) {
		closed = true;
		// A rejected history transaction leaves its lease open unless it was superseded.
		// A turn taken back before its dispatch did not fail, and leaves nothing to look into.
		await (isTurnNotStarted(error)
			? lease.finish(++sequence, "stopped")
			: lease.finish(++sequence, "blocked", failureOf(error)));
		throw error;
	}
	const ended = failure
		? lease.finish(++sequence, outcome, failure)
		: lease.finish(++sequence, outcome);
	return (await ended) ? result : undefined;
}
