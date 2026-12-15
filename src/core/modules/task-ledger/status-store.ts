import type { TransactionSQL } from "bun";
import type { Actor } from "./access.ts";
import { TaskLedgerError, type TaskStatusCard } from "./ledger.ts";
import { visible } from "./reads.ts";
import {
	advance,
	type CardEvent,
	type CardState,
	type TaskEvent,
} from "./status-flow.ts";

/** The link, not a caller-supplied room or task, determines which book owns this card. */
export async function statusCards(
	tx: TransactionSQL,
	actor: Actor,
): Promise<TaskStatusCard[]> {
	if (!actor.manager) throw new TaskLedgerError("denied");
	const rows: (Omit<TaskStatusCard, "placement" | "placedAt"> & {
		placement: string;
	})[] = await tx`
		SELECT e.conversation_id AS "conversationId", e.task_id AS "taskId", e.session_agent AS agent,
			e.assignment_version AS "assignmentVersion", c.status, c.revision, c.updated_at AS "updatedAt", c.placement,
			(t.status <> 'open' OR t.assignment_version <> e.assignment_version OR a.name IS NULL) AS "readOnly"
		FROM ledger_tasks t JOIN ledger_events e ON e.team_id = t.team_id AND e.owner_id = t.owner_id AND e.task_id = t.id
		JOIN ledger_status_cards c ON c.conversation_id = e.conversation_id
		LEFT JOIN agents a ON a.guild_id = t.team_id AND a.name = e.session_agent AND a.status = 'active'
			AND a.parent IS NULL AND extract(epoch FROM a.created_at)::text = t.assignee_generation
		WHERE ${visible(tx, actor)} ORDER BY c.placement, e.conversation_id`;
	return rows.map((row) => ({
		...row,
		placement: Number(row.placement),
		placedAt: new Date(Math.floor(Number(row.placement) / 1000)),
	}));
}

/** Order only actual moves, not all writes. Keep microseconds for ties within one JS millisecond.
 * The next statement after the lock sees the previous book writer's commit, even across tasks. */
async function place(tx: TransactionSQL, actor: Actor) {
	const key = JSON.stringify(["ledger-status", actor.team, actor.owner]);
	await tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
	const [row] = await tx`
		SELECT greatest((extract(epoch FROM clock_timestamp()) * 1000000)::bigint, max(c.placement) + 1) AS position
		FROM ledger_status_cards c JOIN ledger_events e USING (conversation_id)
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner}`;
	return Number(row.position);
}

/** All writers hold the live task's row lock first, including the first run (no card yet).
 * Keep cursor-only writes invisible to readers and compare revisions on replacement. */
export async function project(
	tx: TransactionSQL,
	actor: Actor,
	id: string,
	event: CardEvent,
) {
	const [previous]: (CardState & { revision: number; placement: string })[] =
		await tx`
		SELECT status, revision, placement, lease, last_sequence FROM ledger_status_cards WHERE conversation_id = ${id}`;
	const next = advance(previous, event);
	if (!next) return "stale";
	const position = next.move
		? await place(tx, actor)
		: Number(previous?.placement);
	const revision = (previous?.revision ?? 0) + Number(next.changed);
	const [written] = await tx`
		INSERT INTO ledger_status_cards AS c (conversation_id, status, revision, updated_at, placement, lease, last_sequence)
		VALUES (${id}, ${next.status}, ${revision}, clock_timestamp(), ${position}, ${next.lease}, ${next.sequence})
		ON CONFLICT (conversation_id) DO UPDATE SET
			status = excluded.status, revision = excluded.revision, placement = excluded.placement,
			updated_at = CASE WHEN ${next.changed} THEN excluded.updated_at ELSE c.updated_at END,
			lease = excluded.lease, last_sequence = excluded.last_sequence
		WHERE c.revision = ${previous?.revision ?? 0}
		RETURNING revision`;
	if (!written) throw new TaskLedgerError("conflict");
	return next.changed ? "changed" : "unchanged";
}

/** The caller holds the task lock in the same transaction as its ledger change. */
export async function projectAssignment(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
	assignment: number,
	kind: TaskEvent,
) {
	const rows: { conversation_id: string }[] = await tx`
		SELECT e.conversation_id FROM ledger_events e JOIN ledger_status_cards c USING (conversation_id)
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner} AND e.task_id = ${taskId}
			AND e.assignment_version = ${assignment} ORDER BY c.placement, e.conversation_id`;
	for (const row of rows)
		await project(tx, actor, row.conversation_id, { kind });
	return rows.length > 0;
}
