import type { TransactionSQL } from "bun";
import type { Actor, Book } from "./access.ts";
import { TaskLedgerError } from "./ledger.ts";
import type { TaskFailure } from "./ledger-history.ts";
import type { TaskStatusCard } from "./ledger-status.ts";
import { visible } from "./reads.ts";
import { runnerScope } from "./runner.ts";
import {
	advance,
	type CardEvent,
	type CardState,
	type TaskEvent,
} from "./status-flow.ts";

/** Join even an archived definition so its writer finds exactly the cards a reader would see. */
function linkedCards(tx: TransactionSQL) {
	return tx`FROM ledger_tasks t JOIN ledger_events e ON e.team_id = t.team_id AND e.owner_id = t.owner_id AND e.task_id = t.id
		JOIN ledger_status_cards c ON c.conversation_id = e.conversation_id
		LEFT JOIN agents a ON a.guild_id = t.team_id AND a.name = e.session_agent AND a.parent IS NULL
			AND extract(epoch FROM a.created_at)::text = t.assignee_generation`;
}

function current(tx: TransactionSQL) {
	return tx`t.status = 'open' AND t.assignment_version = e.assignment_version`;
}

/** The link, not a caller-supplied room or task, determines which book owns this card. */
export async function statusCards(
	tx: TransactionSQL,
	actor: Actor,
	requests = false,
): Promise<TaskStatusCard[]> {
	if (!actor.manager) throw new TaskLedgerError("denied");
	const rows: (Omit<
		TaskStatusCard,
		"placement" | "placedAt" | "requestId" | "failure"
	> & {
		placement: string;
		requestId: string | null;
		failure: TaskFailure | null;
	})[] = await tx`
		SELECT e.conversation_id AS "conversationId", e.task_id AS "taskId", e.session_agent AS agent,
			e.assignment_version AS "assignmentVersion", c.status,
			CASE WHEN c.status = 'blocked' THEN c.failure END AS failure, c.revision, c.updated_at AS "updatedAt", c.placement,
			(SELECT r.request_id FROM ledger_turn_requests r WHERE ${requests} AND r.conversation_id = e.conversation_id AND r.lease = c.lease) AS "requestId",
			(NOT (${current(tx)}) OR a.status IS DISTINCT FROM 'active') AS "readOnly"
		${linkedCards(tx)}
		WHERE ${visible(tx, actor)} ORDER BY c.placement, e.conversation_id`;
	return rows.map(({ requestId, failure, ...row }) => ({
		...row,
		...(failure && { failure }),
		...(requestId && { requestId }),
		placement: Number(row.placement),
		placedAt: new Date(Math.floor(Number(row.placement) / 1000)),
	}));
}

/** Order only actual moves, not all writes. Keep microseconds for ties within one JS millisecond.
 * The next statement after the lock sees the previous book writer's commit, even across tasks. */
async function place(tx: TransactionSQL, actor: Book) {
	const key = JSON.stringify(["ledger-status", actor.team, actor.owner]);
	await tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
	const [row] = await tx`
		SELECT greatest((extract(epoch FROM clock_timestamp()) * 1000000)::bigint, max(c.placement) + 1) AS position
		FROM ledger_status_cards c JOIN ledger_events e USING (conversation_id)
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner}`;
	return Number(row.position);
}

/** A rename also reaches past assignments and preserves leases. */
function rename(previous: CardState | undefined) {
	if (!previous) throw new TaskLedgerError("conflict");
	return {
		status: previous.status,
		changed: true,
		move: false,
		lease: previous.lease,
		sequence: previous.last_sequence,
	};
}

interface StoredCard extends CardState {
	failure: TaskFailure | null;
	revision: number;
	placement: string;
	runner_scope: string | null;
	runner_pid: number | null;
	runner_lease: string | null;
}

/** Run and task writers lock the task then share-lock its definition. The definition writer
 * already holds its exclusive lock and must never lock a task in the opposite order. */
export async function project(
	tx: TransactionSQL,
	actor: Book,
	id: string,
	event: CardEvent | { kind: "rename" },
) {
	const [previous]: StoredCard[] = await tx`
		SELECT status, failure, revision, placement, lease, last_sequence, runner_scope, runner_pid, runner_lease
		FROM ledger_status_cards WHERE conversation_id = ${id}`;
	const next =
		event.kind === "rename" ? rename(previous) : advance(previous, event);
	if (!next) return "stale";
	const position = next.move
		? await place(tx, actor)
		: Number(previous?.placement);
	const revision = (previous?.revision ?? 0) + Number(next.changed);
	// The archive heartbeat reads updated_at as activity, not as a caption change.
	const activity = next.changed && event.kind !== "rename";
	// Publication and the runner binding are one write, including same-revision takeover.
	// Renames and progress preserve the binding; settlement and revocation drop it.
	const scope = event.kind === "start" ? runnerScope() : null;
	const runner =
		event.kind === "start"
			? scope
				? {
						runner_scope: scope,
						runner_pid: process.pid,
						runner_lease: event.lease,
					}
				: undefined
			: next.lease
				? previous
				: undefined;
	// Only the end of a turn says why it failed. A rename keeps it; whatever else follows drops it.
	const failure =
		next.status !== "blocked"
			? null
			: "sequence" in event
				? (event.failure ?? null)
				: (previous?.failure ?? null);
	const [written] = await tx`
		INSERT INTO ledger_status_cards AS c (conversation_id, status, failure, revision, updated_at, placement, lease, last_sequence,
			runner_scope, runner_pid, runner_lease)
		VALUES (${id}, ${next.status}, ${failure}, ${revision}, clock_timestamp(), ${position}, ${next.lease}, ${next.sequence},
			${runner?.runner_scope ?? null}, ${runner?.runner_pid ?? null}, ${runner?.runner_lease ?? null})
		ON CONFLICT (conversation_id) DO UPDATE SET
			status = excluded.status, failure = excluded.failure, revision = excluded.revision, placement = excluded.placement,
			updated_at = CASE WHEN ${activity} THEN excluded.updated_at ELSE c.updated_at END,
			lease = excluded.lease, last_sequence = excluded.last_sequence,
			runner_scope = excluded.runner_scope, runner_pid = excluded.runner_pid, runner_lease = excluded.runner_lease
		WHERE c.revision = ${previous?.revision ?? 0} AND c.lease IS NOT DISTINCT FROM ${previous?.lease ?? null}
		RETURNING revision`;
	if (!written) throw new TaskLedgerError("conflict");
	return next.changed ? "changed" : "unchanged";
}

/** The definition update and every affected card commit together, even without a live listener. */
export async function projectAvailability(
	tx: TransactionSQL,
	team: string,
	name: string,
) {
	// A first request can already be saved without any status card. The definition
	// writer holds its exclusive lock and must not acquire a task lock in reverse.
	await tx`UPDATE ledger_turn_requests r SET pending = false, opening_until = NULL FROM ledger_events e
		WHERE (r.pending OR r.opening_until IS NOT NULL)
		AND r.conversation_id = e.conversation_id AND e.team_id = ${team} AND e.session_agent = ${name}`;
	// A later restore can reuse both name and birth. Retire the actual item
	// dispatch, not the assignment, while the definition is exclusively locked.
	await tx`UPDATE ledger_todo_starts s SET live=false FROM ledger_todos i JOIN ledger_events e USING (conversation_id)
		WHERE s.live AND s.item_id=i.id AND e.team_id=${team} AND s.agent=${name}`;
	const rows: { owner: string; id: string }[] = await tx`
		SELECT t.owner_id AS owner, e.conversation_id AS id ${linkedCards(tx)}
		WHERE t.team_id = ${team} AND a.name = ${name} AND ${current(tx)}`;
	const owners = new Set<string>();
	for (const { owner, id } of rows) {
		await project(tx, { team, owner }, id, { kind: "availability" });
		owners.add(owner);
	}
	return owners;
}

export type TaskProjection =
	| { kind: TaskEvent; assignment: number }
	| { kind: "rename"; managed: boolean };

/** The caller holds the task lock in the same transaction as its ledger change. */
export async function projectTask(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
	event: TaskProjection,
) {
	if (event.kind !== "rename") {
		await tx`UPDATE ledger_todo_starts s SET live=false FROM ledger_todos i JOIN ledger_events e USING (conversation_id)
			WHERE s.live AND s.item_id=i.id AND e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${taskId}`;
		await tx`UPDATE ledger_turn_requests r SET pending = false, opening_until = NULL FROM ledger_events e
			WHERE (r.pending OR r.opening_until IS NOT NULL)
			AND r.conversation_id = e.conversation_id AND e.team_id = ${actor.team}
			AND e.owner_id = ${actor.owner} AND e.task_id = ${taskId} AND e.assignment_version = ${event.assignment}`;
	}
	const scope =
		event.kind === "rename"
			? tx`true`
			: tx`e.assignment_version = ${event.assignment}`;
	const rows: { conversation_id: string }[] = await tx`
		SELECT e.conversation_id FROM ledger_events e JOIN ledger_status_cards c USING (conversation_id)
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner} AND e.task_id = ${taskId}
			AND ${scope} ORDER BY c.placement, e.conversation_id`;
	for (const row of rows) await project(tx, actor, row.conversation_id, event);
	// A title change bumps the card revision but does not replace its run.
	// Keep tracking that exact settlement so a revoked wait can go idle.
	if (event.kind === "rename" && event.managed)
		await tx`UPDATE ledger_approval_origins o SET waiting_revision=c.revision
			FROM ledger_status_cards c WHERE o.conversation_id=c.conversation_id
			AND o.team=${actor.team} AND o.owner_id=${actor.owner} AND o.task_id=${taskId}
			AND o.waiting_revision=c.revision-1 AND c.lease IS NULL`;
	return rows.length > 0;
}
