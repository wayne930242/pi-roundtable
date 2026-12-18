import type { TransactionSQL } from "bun";
import type { Book } from "./access.ts";
import type { TaskLedgerView } from "./ledger.ts";
import type { PageCursors } from "./list-pages.ts";

export type StandingRequest = Awaited<
	ReturnType<NonNullable<TaskLedgerView["requestStanding"]>>
>;
export interface StandingPosition {
	ordinal: string;
	snapshot: string;
}

/** No join to the task brief, messages, or items, even for search. The original
 * campaign event names the proposer even after reassignment or a team move. */
function selection(tx: TransactionSQL, book: Book, page = false) {
	return tx`SELECT r.id, r.task_id AS "taskId", r.created_at AS "createdAt",
		r.conversation_id AS "conversationId", CASE WHEN r.owner_key IS NULL THEN e.session_agent END AS agent,
		r.reason, r.suggested_schedule AS "suggestedSchedule", r.future_work AS "futureWork",
		coalesce(d.status, 'pending') AS status, d.decided_at AS "decidedAt",
		1 + (v.request_id IS NOT NULL)::int + (d.request_id IS NOT NULL)::int AS version,
		CASE WHEN v.request_id IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object('agent', v.agent,
			'taskVersion', v.task_version, 'duplicateCheck', v.duplicate_check, 'document', v.document,
			'assignee', v.assignee, 'schedules', v.schedules)) END AS review
		${page ? tx`, r.ordinal::text AS ordinal, pg_current_snapshot()::text AS snapshot` : tx``}
		FROM ledger_standing_requests r LEFT JOIN ledger_standing_decisions d ON d.request_id=r.id
		LEFT JOIN ledger_standing_reviews v ON v.request_id=r.id
		LEFT JOIN ledger_events e ON e.conversation_id=r.conversation_id AND e.task_id=r.task_id
			AND e.owner_id=r.owner_id AND e.team_id=r.team_id
		WHERE r.team_id=${book.team} AND r.owner_id=${book.owner}`;
}

function project({ review, ...request }: StandingRequest): StandingRequest {
	return review ? { ...request, review } : request;
}

export async function standingRecord(
	tx: TransactionSQL,
	book: Book,
	id: string,
) {
	const [row]: StandingRequest[] =
		await tx`${selection(tx, book)} AND r.id=${id}`;
	return row && project(row);
}

export async function inbox(
	tx: TransactionSQL,
	book: Book,
	taskId: string | undefined,
	query: string,
	limit: number,
	{ after, finish }: ReturnType<PageCursors<StandingPosition>["open"]>,
) {
	// Different tasks can commit out of ordinal order. As in task paging, exclude
	// transactions not yet visible to page one. A decision never changes r.xmin.
	const boundary = after
		? tx`AND r.ordinal < ${after.ordinal}::bigint
			AND age(r.xmin) > age(pg_snapshot_xmax(${after.snapshot}::pg_snapshot)::xid)
			AND r.xmin NOT IN (SELECT pg_snapshot_xip(${after.snapshot}::pg_snapshot)::xid)`
		: tx``;
	const rows: (StandingRequest & StandingPosition)[] = await tx`
		${selection(tx, book, true)} ${boundary}
		${taskId === undefined ? tx`` : tx`AND r.task_id=${taskId}`}
		AND (${query} = '' OR strpos(lower(r.reason), lower(${query})) > 0
			OR strpos(lower(r.suggested_schedule), lower(${query})) > 0
			OR strpos(lower(r.future_work), lower(${query})) > 0)
		ORDER BY r.ordinal DESC LIMIT ${limit + 1}`;
	const last = rows.length > limit ? rows[limit - 1] : undefined;
	return {
		requests: rows
			.slice(0, limit)
			.map(({ ordinal, snapshot, ...record }) => project(record)),
		...finish(
			last && {
				ordinal: last.ordinal,
				snapshot: after?.snapshot ?? last.snapshot,
			},
		),
	};
}
