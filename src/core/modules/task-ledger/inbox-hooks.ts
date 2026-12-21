import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SQL, TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Actor, Book, LedgerHost } from "./access.ts";
import { applyChange, text } from "./commands.ts";
import { TaskLedgerError } from "./ledger-error.ts";
import { type TaskRow, visible } from "./reads.ts";

export interface Target extends Book {
	taskId: string;
}

interface Settings {
	name: string;
	once?: boolean;
	expiresInMinutes?: number | null;
}

interface Hook {
	id: string;
	name: string;
	once: boolean;
	created: string;
	createdBy: "owner";
	expiresAt: string | null;
	lastUsed: string | null;
}

interface Guard {
	taskId: string;
	checkSession(tx: TransactionSQL): Promise<boolean>;
	veto(): boolean;
}

export interface OwnerWebhookView {
	webhooks?(guard: Guard): {
		list(): Promise<{ webhooks: Hook[]; unread: number }>;
		create(input: Settings): Promise<{ webhook: Hook; token: string }>;
		revoke(id: string): Promise<boolean>;
	};
}

interface Row {
	id: string;
	name: string;
	once: boolean;
	created_at: Date;
	expires_at: Date | null;
	last_used_at: Date | null;
}

const view = (row: Row): Hook => ({
	id: row.id,
	name: row.name,
	once: row.once,
	createdBy: "owner",
	created: row.created_at.toISOString(),
	expiresAt: row.expires_at?.toISOString() ?? null,
	lastUsed: row.last_used_at?.toISOString() ?? null,
});
const hash = (token: string) =>
	createHash("sha256").update(token).digest("hex");

export function ownerWebhooks(
	transaction: <T>(
		operation: (tx: TransactionSQL, actor: Actor) => Promise<T>,
	) => Promise<T>,
	identity?: IdentityRef,
): NonNullable<OwnerWebhookView["webhooks"]> {
	return (guard) => {
		const id = text(guard.taskId);
		const checked = <T>(
			use: (tx: TransactionSQL, actor: Actor) => Promise<T>,
		) =>
			transaction(async (tx, actor) => {
				if (!actor.manager || actor.agent !== null)
					throw new TaskLedgerError("denied");
				const [task] =
					await tx`SELECT 1 FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id=${id} FOR UPDATE`;
				if (
					!task ||
					!(await lockOwner(tx, actor.owner, identity)) ||
					(await guard.checkSession(tx)) !== true ||
					guard.veto() !== false
				)
					throw new TaskLedgerError("denied");
				const result = await use(tx, actor);
				if (guard.veto() !== false) throw new TaskLedgerError("denied");
				return result;
			});
		const live = (
			tx: TransactionSQL,
			actor: Book,
		) => tx`team_id=${actor.team} AND owner_id=${actor.owner} AND task_id=${id}
			AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())`;
		return {
			list: () =>
				checked(async (tx, actor) => {
					const hooks: Row[] =
						await tx`SELECT id,name,once,created_at,expires_at,last_used_at FROM ledger_task_webhooks WHERE ${live(tx, actor)} ORDER BY created_at,id`;
					const [count] =
						await tx`SELECT count(*)::int AS unread FROM ledger_task_inbox i JOIN ledger_task_webhooks h ON h.id=i.hook_id
					WHERE h.team_id=${actor.team} AND h.owner_id=${actor.owner} AND h.task_id=${id} AND i.dispatched IS NULL AND i.stopped_by IS NULL`;
					return { webhooks: hooks.map(view), unread: count.unread };
				}),
			create: ({ name, once = false, expiresInMinutes: minutes = null }) =>
				checked(async (tx, actor) => {
					const label = text(name).trim();
					if (
						!label ||
						label.length > 80 ||
						typeof once !== "boolean" ||
						(minutes !== null &&
							(!Number.isInteger(minutes) || minutes < 1 || minutes > 10080))
					)
						throw new TaskLedgerError("invalid");
					const [count] =
						await tx`SELECT count(*)::int AS n FROM ledger_task_webhooks WHERE ${live(tx, actor)} AND (expires_at IS NULL)=${minutes === null}`;
					if (count.n >= (minutes === null ? 10 : 20))
						throw new TaskLedgerError("conflict");
					const token = randomBytes(32).toString("base64url");
					const [row]: Row[] =
						await tx`INSERT INTO ledger_task_webhooks (id,team_id,owner_id,task_id,name,once,token_hash,expires_at)
					VALUES (${randomBytes(9).toString("base64url")},${actor.team},${actor.owner},${id},${label},${once},${hash(token)},
						clock_timestamp() + ${minutes}::integer * interval '1 minute') RETURNING *`;
					if (!row) throw new TaskLedgerError("conflict");
					return { webhook: view(row), token };
				}),
			revoke: (hook) =>
				checked(async (tx, actor) => {
					const [row] =
						await tx`UPDATE ledger_task_webhooks SET revoked_at=clock_timestamp() WHERE id=${text(hook)} AND ${live(tx, actor)} RETURNING 1`;
					return !!row;
				}),
		};
	};
}

/** The credential grants exactly one operation: deposit data. A slow body reader
 * does not reserve a once URL, hold a task lock, or postpone its expiry. */
export function incomingHook(
	sql: SQL,
	host: LedgerHost,
	wake: (target: Target) => void,
	publish: (book: Book) => Promise<unknown>,
) {
	return async (id: string, token: string) => {
		const team = host.server.team.teamId ?? host.server.team.guildId;
		if (!team || !/^[\w-]{12}$/.test(id) || !/^[\w-]{43}$/.test(token)) return;
		const [hook]: { owner: string; taskId: string; token_hash: string }[] =
			await sql`SELECT owner_id AS owner, task_id AS "taskId",token_hash FROM ledger_task_webhooks
			WHERE id=${id} AND team_id=${team} AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())`;
		const digest = hash(token);
		if (
			!timingSafeEqual(
				Buffer.from(digest),
				Buffer.from(hook?.token_hash ?? hash(`${token}.`)),
			) ||
			!hook
		)
			return;
		const { owner, taskId } = hook;
		const actor: Actor = { team, owner, manager: true, agent: null };
		return async (payload: string) => {
			if (
				Buffer.byteLength(text(payload)) > 16384 ||
				(await host.identity.tierOf(owner)) !== "owner"
			)
				return false;
			const accepted = await sql.begin(async (tx) => {
				const [task]: TaskRow[] =
					await tx`SELECT t.* FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id=${taskId} FOR UPDATE`;
				if (!task) return false;
				if (task.assignee)
					await tx`SELECT 1 FROM agents WHERE guild_id=${team} AND name=${task.assignee} FOR SHARE`;
				if (!(await lockOwner(tx, owner))) return false;
				const [taken] =
					await tx`UPDATE ledger_task_webhooks SET last_used_at=clock_timestamp(), revoked_at=CASE WHEN once THEN clock_timestamp() END
					WHERE id=${id} AND token_hash=${digest} AND team_id=${team} AND owner_id=${owner} AND task_id=${taskId}
					AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp()) RETURNING 1`;
				if (!taken) return false;
				if (task.status !== "open")
					await applyChange(tx, host, actor, taskId, task.version, {
						kind: "reopen",
					});
				// A post can land between preparing a successor and publishing its
				// first lease. In that gap follow the remaining unread receipts.
				await tx`INSERT INTO ledger_task_inbox(hook_id,payload,preferred) VALUES (${id},${payload},CASE WHEN ${task.status === "open"} THEN coalesce((
					SELECT r.conversation_id FROM ledger_task_mains m JOIN ledger_turn_requests r USING(lease)
					JOIN ledger_events e USING(conversation_id)
					WHERE m.team_id=${team} AND m.owner_id=${owner} AND m.task_id=${taskId} AND e.assignment_version=${task.assignment_version}
				),(
					SELECT e.conversation_id FROM ledger_events e JOIN ledger_status_cards c USING(conversation_id)
					WHERE e.team_id=${team} AND e.owner_id=${owner} AND e.task_id=${taskId} AND e.assignment_version=${task.assignment_version}
					AND (c.lease IS NOT NULL OR c.status='waiting') ORDER BY (c.lease IS NOT NULL) DESC,c.updated_at DESC LIMIT 1
				),(
					SELECT i.preferred FROM ledger_task_inbox i JOIN ledger_task_webhooks h ON h.id=i.hook_id
					WHERE h.team_id=${team} AND h.owner_id=${owner} AND h.task_id=${taskId}
					AND i.dispatched IS NULL AND i.stopped_by IS NULL ORDER BY i.ordinal LIMIT 1
				)) END)`;
				return true;
			});
			if (accepted) {
				wake({ team, owner, taskId });
				await publish(actor);
			}
			return accepted;
		};
	};
}
