import type { SQL, TransactionSQL } from "bun";
import type { QueuePort } from "../../contract/channels.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import type { Logger } from "../../kernel/log.ts";
import type { Service } from "../../plugin-api/plugin.ts";
import type { ScheduleStore } from "../../plugin-api/services.ts";
import { PgScheduleStore } from "../schedules/schedule-store.ts";
import { type Actor, type Book, bindActor, type LedgerHost } from "./access.ts";
import { reconcileApprovals } from "./approval-status.ts";
import { applyChange } from "./commands.ts";
import { visible } from "./reads.ts";
import { exited } from "./runner.ts";

const day = 86_400_000;
const hour = 3_600_000;

interface Candidate {
	status: "open" | "completed";
	id: string;
	version: number;
	conversations: string[];
}

/** Activity does not increment the task version. Read it again after taking the same
 * lock as startRun and history writes, in a new statement with a fresh snapshot. */
async function stillQuiet(
	tx: TransactionSQL,
	actor: Actor,
	task: Candidate,
	cutoff: Date,
	localSchedules: boolean,
) {
	const [locked] = await tx`
		SELECT 1 FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id = ${task.id}
			AND t.version = ${task.version} AND t.status <> 'archived' AND t.updated_at <= ${cutoff}
			AND t.standing_request_id IS NULL
		FOR UPDATE SKIP LOCKED`;
	if (!locked) return false;
	// The built-in store shares this database. Read every linked schedule in the
	// same post-lock snapshot as activity, without checking out a second connection.
	const scheduled =
		localSchedules && task.conversations.length
			? tx`EXISTS (SELECT 1 FROM schedules WHERE channel_key IN ${tx(task.conversations.map(taskChannel))})`
			: tx`false`;
	// A standing request can predate the first conversation. Like a held action,
	// it protects the task until a decision, which counts as activity on open work.
	const [active] = await tx`
		SELECT 1 FROM ledger_task_inbox i JOIN ledger_task_webhooks h ON h.id=i.hook_id
		WHERE h.team_id=${actor.team} AND h.owner_id=${actor.owner} AND h.task_id=${task.id}
			AND i.dispatched IS NULL AND i.stopped_by IS NULL
		UNION ALL
		SELECT 1 FROM ledger_standing_requests r LEFT JOIN ledger_standing_decisions d ON d.request_id=r.id
		WHERE r.team_id=${actor.team} AND r.owner_id=${actor.owner} AND r.task_id=${task.id}
			AND (d.request_id IS NULL OR (${task.status === "open"} AND d.decided_at > ${cutoff}))
		UNION ALL
		SELECT 1 FROM ledger_events e LEFT JOIN ledger_status_cards c USING (conversation_id)
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner} AND e.task_id = ${task.id}
			AND e.conversation_id IS NOT NULL AND (
				c.lease IS NOT NULL OR c.status IN ('running', 'using-tool', 'writing', 'waiting', 'blocked')
				OR ${scheduled}
				-- A successful turn leaves an idle card even when its todo needs help.
				-- Completion retains progress; a closing retires only that campaign.
				OR EXISTS (SELECT 1 FROM ledger_todos i
					WHERE i.conversation_id = e.conversation_id AND i.result IS NULL
						AND i.progress->>'status' IN ('blocked', 'waiting')
						AND NOT EXISTS (SELECT 1 FROM ledger_campaign_closings x
							WHERE x.conversation_id = i.conversation_id))
				OR (${task.status === "open"} AND (c.updated_at > ${cutoff}
					OR EXISTS (SELECT 1 FROM ledger_todos i WHERE i.conversation_id = e.conversation_id AND i.activity_at > ${cutoff})
					OR EXISTS (SELECT 1 FROM ledger_messages m WHERE m.conversation_id = e.conversation_id AND m.at > ${cutoff})))
			) LIMIT 1`;
	if (active) return false;
	return !(await todosRunning(tx, actor, task.id));
}

/** Dedicated turns have no status card or room queue. Protect even a reserved
 * request, unless its process can be proven gone on this boot. */
export async function todosRunning(
	tx: TransactionSQL,
	{ team, owner }: Book,
	taskId: string,
) {
	const turns: { scope: string | null; pid: number }[] = await tx`
		SELECT s.runner_scope AS scope, s.runner_pid AS pid FROM ledger_todo_starts s
		JOIN ledger_todos i ON i.id=s.item_id JOIN ledger_events e USING (conversation_id)
		WHERE s.live AND e.team_id=${team} AND e.owner_id=${owner} AND e.task_id=${taskId}`;
	return turns.some(({ scope, pid }) => scope === null || !exited(scope, pid));
}

export async function hasHold(
	host: LedgerHost,
	task: Pick<Candidate, "conversations">,
) {
	const { runtime } = host.server;
	for (const id of task.conversations) {
		const key = taskChannel(id);
		if (await (runtime.hasHeldActions?.(key) ?? runtime.heldActions(key)))
			return true;
	}
	return false;
}

export function archiveSweep(
	sql: SQL,
	host: LedgerHost,
	publish: (actor: Actor) => Promise<unknown>,
) {
	return async (
		schedules: Pick<ScheduleStore, "all">,
		queue: Pick<QueuePort, "size" | "closed">,
		now = new Date(),
	) => {
		const { team } = host.server;
		const teamId = team.teamId ?? team.guildId;
		if (!teamId) return;
		const completed = new Date(now.getTime() - 7 * day);
		const inactive = new Date(now.getTime() - 30 * day);
		for (const owner of await host.identity.owners()) {
			if (owner.disabled) continue;
			const tasks: Candidate[] = await sql`
				SELECT id, version, status, ARRAY(
					SELECT e.conversation_id FROM ledger_events e
					WHERE e.team_id = t.team_id AND e.owner_id = t.owner_id AND e.task_id = t.id
						AND e.conversation_id IS NOT NULL
				) AS conversations
				FROM ledger_tasks t WHERE t.team_id = ${teamId} AND t.owner_id = ${owner.id}
					AND t.standing_request_id IS NULL
					AND ((status = 'completed' AND updated_at <= ${completed})
						OR (status = 'open' AND updated_at <= ${inactive}))`;
			if (!tasks.length) continue;
			const authorize = bindActor(
				host,
				await host.identity.speakerFor(owner.id),
			);
			for (const task of tasks) {
				if (queue.closed) return;
				if (task.conversations.some((id) => queue.size(taskChannel(id))))
					continue;
				if (await hasHold(host, task)) continue;
				const verify = await authorize();
				const localSchedules = schedules instanceof PgScheduleStore;
				// A replacement store owns its connection. Ask once for a coherent
				// snapshot, not once per channel (a schedule can move between reads).
				if (!localSchedules && task.conversations.length) {
					const keys = new Set(task.conversations.map(taskChannel));
					if ((await schedules.all()).some(({ channel }) => keys.has(channel)))
						continue;
				}
				const changed = await sql.begin(async (tx) => {
					const actor = await verify(tx);
					if (actor.team !== teamId || actor.owner !== owner.id) return;
					if (host.approvalProducer)
						await reconcileApprovals(tx, host, actor, task.id);
					const cutoff = task.status === "completed" ? completed : inactive;
					if (!(await stillQuiet(tx, actor, task, cutoff, localSchedules)))
						return;
					// A turn is admitted before it can write a card. Recheck the live queue
					// and any newly held actions under the same lock as the history fence.
					if (queue.closed) return;
					for (const id of task.conversations) {
						const key = taskChannel(id);
						const { runtime } = host.server;
						if (
							runtime.hasHeldActions
								? await runtime.hasHeldActions(key, tx)
								: runtime.pendingConfirmation(key)
						)
							return;
					}
					if (
						queue.closed ||
						task.conversations.some((id) => queue.size(taskChannel(id)))
					)
						return;
					const archived = await applyChange(
						tx,
						host,
						actor,
						task.id,
						task.version,
						{ kind: "archive" },
					);
					if (archived.changed) return actor;
				});
				if (changed) await publish(changed);
			}
		}
	};
}

export function archiveHeartbeat(
	run: () => Promise<void>,
	logger: Logger,
): Service {
	let timer: ReturnType<typeof setInterval> | undefined;
	let pending: Promise<void> | undefined;
	const tick = () => {
		pending ??= run()
			.catch((err: unknown) =>
				logger.warn({ err }, "task archive check failed"),
			)
			.finally(() => {
				pending = undefined;
			});
		return pending;
	};
	const stop = () => {
		clearInterval(timer);
		timer = undefined;
	};
	return {
		name: "task-archive",
		start() {
			timer = setInterval(tick, hour);
			return tick();
		},
		beginDrain: stop,
		async stop() {
			stop();
			await pending;
		},
	};
}
