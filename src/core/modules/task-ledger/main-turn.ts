import type { SQL, TransactionSQL } from "bun";
import type { Target } from "./inbox-hooks.ts";
import { TaskLedgerError } from "./ledger-error.ts";
import { exited, runnerScope } from "./runner.ts";

// Dequeue on the real conversation channel, so Stop and shutdown keep their normal
// targets. Only ledger turns share the second ordering key, across conversations.
const tails = new Map<string, Promise<void>>();

/** The caller already holds the task lock. Never steal a suspended or unknown
 * runner's place on a timeout. Only the observed process's exit proves it free. */
export async function occupied(
	tx: TransactionSQL,
	{ team, owner, taskId }: Target,
) {
	const [main] =
		await tx`SELECT lease,runner_scope,runner_pid FROM ledger_task_mains
		WHERE team_id=${team} AND owner_id=${owner} AND task_id=${taskId} FOR UPDATE`;
	if (!main) return false;
	if (!main.runner_scope || !exited(main.runner_scope, main.runner_pid))
		return true;
	await tx`DELETE FROM ledger_task_mains WHERE lease=${main.lease}`;
	return false;
}

export function mainTurn(sql: SQL, wake: (target: Target) => void) {
	return function bind(target: Target, lease: string, inbox: boolean) {
		const { team, owner, taskId } = target;
		const key = JSON.stringify([team, owner, taskId]);
		return async <T>(run: () => Promise<T>) => {
			const previous = tails.get(key);
			const next = Promise.withResolvers<void>();
			tails.set(key, next.promise);
			try {
				await previous;
				await sql.begin(async (tx) => {
					const [task] =
						await tx`SELECT 1 FROM ledger_tasks WHERE team_id=${team} AND owner_id=${owner} AND id=${taskId} FOR UPDATE`;
					if (!task || (await occupied(tx, target)))
						throw new TaskLedgerError("conflict");
					await tx`INSERT INTO ledger_task_mains(team_id,owner_id,task_id,lease,runner_scope,runner_pid)
						VALUES (${team},${owner},${taskId},${lease},${runnerScope()},${process.pid})`;
				});
				try {
					return await run();
				} finally {
					await sql`DELETE FROM ledger_task_mains WHERE lease=${lease}`;
					if (!inbox) wake(target);
				}
			} finally {
				if (tails.get(key) === next.promise) tails.delete(key);
				next.resolve();
			}
		};
	};
}
