import type { SQL, TransactionSQL } from "bun";
import type { Migration } from "../../db/migrations.ts";
import type { ChannelKey } from "../../domain/sessions.ts";
import { taskChannel } from "../../domain/task-channel.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Service } from "../../plugin-api/plugin.ts";
import type { Actor, Book, LedgerHost } from "./access.ts";
import { checkRevision } from "./commands.ts";
import { conversationWaits, eraseConversations } from "./conversation-rows.ts";
import { hasHold, todosRunning } from "./heartbeat.ts";
import type { Target } from "./inbox-hooks.ts";
import { TaskLedgerError } from "./ledger-error.ts";
import { occupied } from "./main-turn.ts";
import type { ErasedTask, OwnerPurgeView } from "./purge-port.ts";
import { type TaskRow, visible } from "./reads.ts";

/** Written with the deletion and taken out once the files are gone, so a crash between the two
 * leaves the next start the exact conversations whose files to remove. */
export const purgeMigration: Migration = {
	name: "task-purges",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS ledger_purged_files (
			channel text PRIMARY KEY,
			purged_at timestamptz NOT NULL DEFAULT clock_timestamp()
		)`;
	},
};

type Transaction = <T>(
	operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
) => Promise<T>;

function ownerOnly(actor: Actor) {
	if (!actor.manager || actor.agent !== null)
		throw new TaskLedgerError("denied");
}

async function linksOf(tx: TransactionSQL, { team, owner, taskId }: Target) {
	const rows: { id: string }[] =
		await tx`SELECT conversation_id AS id FROM ledger_events
		WHERE team_id=${team} AND owner_id=${owner} AND task_id=${taskId} AND conversation_id IS NOT NULL`;
	return rows.map((row) => row.id);
}

/** Every row the ledger keeps of the task. Its references to ledger_tasks are checked at the
 * commit; the others at each statement, so what refers to a row goes before that row. */
async function eraseTask(tx: TransactionSQL, erased: ErasedTask) {
	const { team, owner, taskId, conversations } = erased;
	const links = tx`(SELECT unnest(${tx.array(conversations, "TEXT")}))`;
	const task = tx`team_id=${team} AND owner_id=${owner} AND task_id=${taskId}`;
	const hooks = tx`(SELECT id FROM ledger_task_webhooks WHERE ${task})`;
	const requests = tx`(SELECT id FROM ledger_standing_requests WHERE ${task})`;
	const todos = tx`(SELECT id FROM ledger_todos WHERE conversation_id IN ${links})`;
	await tx`DELETE FROM ledger_tasks WHERE team_id=${team} AND owner_id=${owner} AND id=${taskId}`;
	await tx`DELETE FROM ledger_task_inbox WHERE hook_id IN ${hooks}`;
	await tx`DELETE FROM ledger_task_webhooks WHERE ${task}`;
	await tx`DELETE FROM ledger_task_mains WHERE ${task}`;
	await tx`DELETE FROM ledger_approval_receipts WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_approval_origins WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_standing_dependencies WHERE item_id IN ${todos}`;
	await tx`DELETE FROM ledger_todo_dependencies WHERE item_id IN ${todos}`;
	await tx`DELETE FROM ledger_todo_comments WHERE thread_id IN
		(SELECT thread_id FROM ledger_todos WHERE conversation_id IN ${links})`;
	await tx`DELETE FROM ledger_todo_starts WHERE item_id IN ${todos}`;
	await tx`DELETE FROM ledger_todo_assignments WHERE item_id IN ${todos}`;
	await tx`DELETE FROM ledger_todos WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_standing_dispatches WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_standing_outings WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_standing_schedules WHERE request_id IN ${requests}`;
	await tx`DELETE FROM ledger_standing_reviews WHERE request_id IN ${requests}`;
	await tx`DELETE FROM ledger_standing_decisions WHERE request_id IN ${requests}`;
	await tx`DELETE FROM ledger_standing_requests WHERE ${task}`;
	await tx`DELETE FROM ledger_campaign_closings WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_campaigns WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_result_files WHERE message_id IN
		(SELECT id FROM ledger_messages WHERE conversation_id IN ${links})`;
	await tx`DELETE FROM ledger_messages WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_status_cards WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_turn_requests WHERE conversation_id IN ${links}`;
	await tx`DELETE FROM ledger_events WHERE ${task}`;
}

/** Deletes archived tasks for good, for their owner only. */
export function taskPurge(
	sql: SQL,
	host: LedgerHost,
	publish: (book: Book) => Promise<unknown>,
) {
	const { purging, server } = host;

	/** The caller holds the task lock. */
	async function inUse(
		tx: TransactionSQL,
		target: Target,
		channels: ChannelKey[],
	) {
		const { team, owner, taskId } = target;
		if (channels.some((key) => purging?.queue.size(key))) return true;
		if (await occupied(tx, target)) return true;
		const [waiting] = await tx`
			SELECT 1 FROM ledger_task_inbox i JOIN ledger_task_webhooks h ON h.id=i.hook_id
			WHERE h.team_id=${team} AND h.owner_id=${owner} AND h.task_id=${taskId}
				AND i.dispatched IS NULL AND i.stopped_by IS NULL
			UNION ALL
			SELECT 1 FROM ledger_events e LEFT JOIN ledger_status_cards c USING (conversation_id)
			LEFT JOIN ledger_turn_requests r USING (conversation_id)
			WHERE e.team_id=${team} AND e.owner_id=${owner} AND e.task_id=${taskId}
				AND (c.lease IS NOT NULL OR r.opening_until > clock_timestamp())
			LIMIT 1`;
		if (waiting || (await todosRunning(tx, target, taskId))) return true;
		const { runtime } = server;
		for (const key of channels)
			if (
				runtime.hasHeldActions
					? await runtime.hasHeldActions(key, tx)
					: runtime.pendingConfirmation(key)
			)
				return true;
		return conversationWaits(tx, channels);
	}

	/** Safe to repeat. A failure leaves the row, so the next start tries again. */
	async function discard() {
		const rows: { channel: ChannelKey }[] =
			await sql`SELECT channel FROM ledger_purged_files ORDER BY purged_at, channel`;
		for (const { channel } of rows) {
			try {
				await server.runtime.deleteConversation(channel);
				await sql`DELETE FROM ledger_purged_files WHERE channel=${channel}`;
			} catch (err) {
				purging?.logger.warn(
					{ channel, err },
					"the files of a deleted task were not removed; the next start tries again",
				);
			}
		}
	}

	function bind(
		transaction: Transaction,
		identity?: IdentityRef,
	): OwnerPurgeView {
		if (!purging) return {};
		return {
			async detachSources(tx, book, sources) {
				await tx`UPDATE ledger_tasks SET work=work-'source'
					WHERE team_id=${book.team}
					AND (${book.owner ?? null}::text IS NULL OR owner_id=${book.owner ?? null})
					AND work->>'source' = ANY(${tx.array([...sources], "TEXT")})`;
			},
			async purge({ id, version }, guard) {
				checkRevision(id, version);
				const targetOf = (actor: Actor): Target => {
					ownerOnly(actor);
					return { team: actor.team, owner: actor.owner, taskId: id };
				};
				// Held actions of another process are read from their own store, outside the lock.
				const held = await hasHold(host, {
					conversations: await transaction((tx, actor) =>
						linksOf(tx, targetOf(actor)),
					),
				});
				const actor = await transaction(async (tx, actor) => {
					const target = targetOf(actor);
					const [task]: TaskRow[] =
						await tx`SELECT t.* FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id=${id} FOR UPDATE`;
					if (!task) throw new TaskLedgerError("not-found");
					const conversations = await linksOf(tx, target);
					const channels = conversations.map(taskChannel);
					const busy = held || (await inUse(tx, target, channels));
					// Nothing of the task, not even a refusal, before the login is known to stand.
					if (
						!(await lockOwner(tx, actor.owner, identity)) ||
						(await guard.checkSession(tx)) !== true ||
						guard.veto() !== false
					)
						throw new TaskLedgerError("denied");
					if (task.version !== version) throw new TaskLedgerError("conflict");
					if (task.status !== "archived")
						throw new TaskLedgerError("transition");
					const erased = { ...target, conversations, channels };
					if (busy || (await guard.erase(tx, erased)) !== true)
						throw new TaskLedgerError("conflict", true);
					await eraseConversations(tx, channels);
					await eraseTask(tx, erased);
					if (channels.length)
						await tx`INSERT INTO ledger_purged_files (channel)
							SELECT unnest(${tx.array(channels, "TEXT")}) ON CONFLICT DO NOTHING`;
					if (guard.veto() !== false) throw new TaskLedgerError("denied");
					return actor;
				});
				// The task is gone from here on: what follows never turns into a refusal.
				await publish(actor);
				await discard().catch((err: unknown) =>
					purging.logger.warn({ err }, "deleted task files were not looked up"),
				);
			},
		};
	}
	const service: Service = { name: "task-purges", start: discard };
	return { bind, service };
}
