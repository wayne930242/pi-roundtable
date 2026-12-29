import type { TransactionSQL } from "bun";
import type { Actor, LedgerHost } from "./access.ts";
import { createTask, text } from "./commands.ts";
import { TaskLedgerError } from "./ledger.ts";
import { detail, type TaskRow } from "./reads.ts";
import { requestFresh } from "./standing-requests.ts";
import { firstRuns, standingTimings } from "./standing-transfer.ts";
import type { TaskChecksView } from "./task-check-port.ts";
import { requestCheck } from "./task-check-records.ts";
import type { CheckRunner } from "./task-check-runner.ts";
import { draft } from "./work-drafts.ts";

/** Makes a task with its check, where the host has one, and has the coordinator look once it is saved. */
export function taskCreator(
	host: LedgerHost,
	run: <T>(
		operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
	) => Promise<T>,
	checks: Pick<CheckRunner, "wake">,
): TaskChecksView["create"] {
	return async (input = {}, checkSource) => {
		const values = {
			title: text(input.title ?? ""),
			description: text(input.description ?? ""),
			assignee: input.assignee == null ? null : text(input.assignee),
		};
		const work = draft(input.work);
		const schedules = input.schedules && standingTimings(input.schedules);
		if (schedules) firstRuns(schedules);
		const task = await run(async (tx, actor) => {
			// Only what an owner asks for is looked over: an agent's own task has been seen by one.
			const checked = host.reviewNewTasks && actor.agent === null;
			if (
				checked
					? !`${values.title}${values.description}`.trim() ||
						(schedules && !host.campaigns)
					: schedules
			)
				throw new TaskLedgerError("invalid");
			const task = await createTask(
				tx,
				host,
				actor,
				values,
				checked ? (work ?? {}) : work,
			);
			if (checked) {
				if (schedules) await requestFresh(tx, actor, task.id, schedules);
				else await requestCheck(tx, actor, task.id, null, {});
			}
			if (checkSource && (await checkSource(tx, task.id)) !== true)
				throw new TaskLedgerError("denied");
			if (!checked) return task;
			const [row]: TaskRow[] =
				await tx`SELECT t.* FROM ledger_tasks t WHERE t.team_id=${actor.team}
				AND t.owner_id=${actor.owner} AND t.id=${task.id}`;
			if (!row) throw new TaskLedgerError("conflict");
			return detail(tx, actor, row);
		});
		if (task.check) checks.wake();
		return task;
	};
}
