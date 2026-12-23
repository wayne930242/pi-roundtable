import type { ReservedSQL, SQL, TransactionSQL } from "bun";
import type { Target } from "./inbox-hooks.ts";
import { TaskLedgerError } from "./ledger-error.ts";
import { exited, runnerScope } from "./runner.ts";
import { project } from "./status-store.ts";

// Dequeue on the real conversation channel, so Stop and shutdown keep their normal
// targets. Only ledger turns share the second ordering key, across conversations.
const tails = new Map<string, Promise<void>>();
const local = new Set<string>();

// One reserved session per pool while any mains run. Only session locks live
// across inference, never a transaction, and not one connection per task.
const pins = new WeakMap<
	SQL,
	{ client: Promise<ReservedSQL>; users: number }
>();
async function pinned<T>(sql: SQL, lease: string, work: () => Promise<T>) {
	if ((sql.options.max ?? 2) < 2) throw new TaskLedgerError("conflict");
	const pin = pins.get(sql) ?? { client: sql.reserve(), users: 0 };
	pins.set(sql, pin);
	pin.users++;
	let client: ReservedSQL | undefined;
	try {
		client = await pin.client;
		const [row] =
			await client`SELECT pg_try_advisory_lock(hashtextextended(${lease}, 560)) AS held`;
		if (!row?.held) throw new TaskLedgerError("conflict");
		local.add(lease);
		try {
			return await work();
		} finally {
			local.delete(lease);
			await client`SELECT pg_advisory_unlock(hashtextextended(${lease}, 560))`;
		}
	} finally {
		if (--pin.users === 0) {
			pins.delete(sql);
			client?.release();
		}
	}
}

/** The caller holds the task lock. Never steal on a timeout. Across boots,
 * namespaces and PID 1 the old process identity is inconclusive; the lock on
 * its private lease survives suspension but not loss of the owning session. */
export async function occupied(tx: TransactionSQL, target: Target) {
	const { team, owner, taskId } = target;
	const [main] =
		await tx`SELECT lease,runner_scope,runner_pid FROM ledger_task_mains
		WHERE team_id=${team} AND owner_id=${owner} AND task_id=${taskId} FOR UPDATE`;
	if (!main) return false;
	if (local.has(main.lease)) return true;
	const [lock] =
		await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${main.lease}, 560)) AS orphan`;
	if (!lock?.orphan) return true;
	// A local peer can still be returning after a database disconnect.
	if (
		main.runner_scope &&
		main.runner_scope === runnerScope() &&
		main.runner_pid > 1 &&
		main.runner_pid !== process.pid &&
		!exited(main.runner_scope, main.runner_pid)
	)
		return true;
	// The exact orphan may still have a published status. Do not retire any
	// direct lease or later takeover on this or another conversation.
	const [request] =
		await tx`SELECT r.conversation_id, e.session_agent FROM ledger_turn_requests r JOIN ledger_events e USING(conversation_id)
		WHERE r.lease=${main.lease} AND e.team_id=${team} AND e.owner_id=${owner} AND e.task_id=${taskId}`;
	if (request) {
		await tx`SELECT 1 FROM agents WHERE guild_id=${team} AND name=${request.session_agent} FOR SHARE`;
		const [card] =
			await tx`SELECT 1 FROM ledger_status_cards WHERE conversation_id=${request.conversation_id} AND lease=${main.lease} FOR UPDATE`;
		if (card)
			await project(tx, target, request.conversation_id, {
				kind: "exit",
				lease: main.lease,
			});
	}
	await tx`DELETE FROM ledger_task_mains WHERE lease=${main.lease}`;
	return false;
}

/** The caller holds the task lock. Whether another process's turn has the task, or one from a host
 * that records no main. This process's own turns are waited for in its queue instead. */
export async function occupiedElsewhere(tx: TransactionSQL, target: Target) {
	const { team, owner, taskId } = target;
	const [main] = await tx`SELECT lease FROM ledger_task_mains
		WHERE team_id=${team} AND owner_id=${owner} AND task_id=${taskId}`;
	if (main && local.has(main.lease)) return false;
	if (main && (await occupied(tx, target))) return true;
	const [running] =
		await tx`SELECT 1 FROM ledger_events e JOIN ledger_status_cards c USING(conversation_id)
		WHERE e.team_id=${team} AND e.owner_id=${owner} AND e.task_id=${taskId} AND c.lease IS NOT NULL LIMIT 1`;
	return !!running;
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
				return await pinned(sql, lease, async () => {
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
						const [released] =
							await sql`DELETE FROM ledger_task_mains WHERE lease=${lease}
							RETURNING EXISTS (SELECT 1 FROM ledger_task_inbox i JOIN ledger_task_webhooks h ON h.id=i.hook_id
							WHERE h.team_id=${team} AND h.owner_id=${owner} AND h.task_id=${taskId} AND i.dispatched IS NULL AND i.stopped_by IS NULL) AS unread`;
						if (!inbox && released?.unread) wake(target);
					}
				});
			} finally {
				if (tails.get(key) === next.promise) tails.delete(key);
				next.resolve();
			}
		};
	};
}
