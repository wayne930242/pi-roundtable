import type { SQL, TransactionSQL } from "bun";
import type { QueuePort } from "../../contract/channels.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import type { Logger } from "../../kernel/log.ts";
import type { Service } from "../../plugin-api/plugin.ts";
import type { ScheduleStore } from "../../plugin-api/services.ts";
import { type Actor, bindActor, type LedgerHost } from "./access.ts";
import { applyChange } from "./commands.ts";
import { visible } from "./reads.ts";

const day = 86_400_000;
const hour = 3_600_000;

interface Candidate {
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
) {
	const [locked] = await tx`
		SELECT 1 FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id = ${task.id}
			AND t.version = ${task.version} AND t.status <> 'archived' AND t.updated_at <= ${cutoff}
		FOR UPDATE SKIP LOCKED`;
	if (!locked) return false;
	const [active] = await tx`
		SELECT 1 FROM ledger_events e LEFT JOIN ledger_status_cards c USING (conversation_id)
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner} AND e.task_id = ${task.id}
			AND e.conversation_id IS NOT NULL AND (
				c.lease IS NOT NULL OR c.status IN ('running', 'using-tool', 'writing', 'waiting', 'blocked')
				OR c.updated_at > ${cutoff}
				OR EXISTS (SELECT 1 FROM ledger_messages m WHERE m.conversation_id = e.conversation_id AND m.at > ${cutoff})
			) LIMIT 1`;
	return !active;
}

/** Check the ports before borrowing a connection. A schedule or hold in any sibling
 * conversation protects the whole task, not every task using the same definition. */
async function protectedTask(
	host: LedgerHost,
	schedules: Pick<ScheduleStore, "forChannel">,
	task: Candidate,
) {
	for (const id of task.conversations) {
		if (await host.server.runtime.heldActions(taskChannel(id))) return true;
	}
	// Restoring holds may wait on storage. Read schedules only after all restores.
	for (const id of task.conversations) {
		if ((await schedules.forChannel(taskChannel(id))).length) return true;
	}
	return false;
}

export function archiveSweep(
	sql: SQL,
	host: LedgerHost,
	publish: (actor: Actor) => Promise<unknown>,
) {
	return async (
		schedules: Pick<ScheduleStore, "forChannel">,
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
			const tasks: (Candidate & { status: "open" | "completed" })[] = await sql`
				SELECT id, version, status, ARRAY(
					SELECT e.conversation_id FROM ledger_events e
					WHERE e.team_id = t.team_id AND e.owner_id = t.owner_id AND e.task_id = t.id
						AND e.conversation_id IS NOT NULL
				) AS conversations
				FROM ledger_tasks t WHERE t.team_id = ${teamId} AND t.owner_id = ${owner.id}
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
				if (await protectedTask(host, schedules, task)) continue;
				const verify = await authorize();
				const changed = await sql.begin(async (tx) => {
					const actor = await verify(tx);
					if (actor.team !== teamId || actor.owner !== owner.id) return;
					const cutoff = task.status === "completed" ? completed : inactive;
					if (!(await stillQuiet(tx, actor, task, cutoff))) return;
					// A turn is admitted before it can write a card. Recheck the live queue
					// and any newly held actions under the same lock as the history fence.
					if (queue.closed) return;
					for (const id of task.conversations) {
						const key = taskChannel(id);
						if (queue.size(key) || host.server.runtime.pendingConfirmation(key))
							return;
					}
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
