import type { SQL, TransactionSQL } from "bun";
import type { StandingRecurrence } from "../schedules/recurrence.ts";
import type { Book } from "./access.ts";
import type { StandingRequest } from "./standing-records.ts";

/** A check row that the caller locked. */
export interface CheckRow {
	id: string;
	team: string;
	owner: string;
	taskId: string;
	requestId: string | null;
	fresh: boolean;
	schedules: StandingRecurrence[] | null;
	state:
		| "queued"
		| "running"
		| "failed"
		| "reviewed"
		| "confirmed"
		| "cancelled";
	version: number;
	attempts: number;
	lease: string | null;
	/** Another process may still have it: its lease runs, whatever became of the process. */
	live: boolean;
	scope: string | null;
	pid: number | null;
	taskVersion: number | null;
	assignee: string | null;
	assigneeGeneration: string | null;
}

export type CheckDraft = Pick<
	NonNullable<StandingRequest["review"]>,
	"duplicateCheck" | "document" | "assignee" | "schedules"
> & { reason?: string };

/** The owner has not decided it. A standing request keeps its decision itself; k is the check. */
function undecided(tx: TransactionSQL) {
	return tx`CASE WHEN k.request_id IS NULL THEN k.state NOT IN ('confirmed','cancelled')
		ELSE NOT EXISTS (SELECT 1 FROM ledger_standing_decisions d WHERE d.request_id=k.request_id) END`;
}

/** The one check of a task its owner is shown: one that failed before one that still runs. */
export function openCheck(
	tx: TransactionSQL,
	taskId: SQL.Query<unknown>,
	book: Book,
	full = false,
) {
	return tx`(SELECT jsonb_strip_nulls(jsonb_build_object('id',k.id,'version',k.version,'request',k.request_id,
			'fresh',k.fresh,'state',CASE WHEN k.state IN ('queued','running') THEN 'checking' ELSE k.state END,
			'failure',k.failure,'schedules',k.schedules,'reason',k.reason
			${
				full
					? tx`,'review',CASE WHEN k.document IS NOT NULL THEN jsonb_build_object('agent',k.agent,
				'taskVersion',k.task_version,'duplicateCheck',k.duplicate_check,'document',k.document,'assignee',k.assignee) END`
					: tx``
			}))
		FROM ledger_task_checks k WHERE k.team_id=${book.team} AND k.owner_id=${book.owner} AND k.task_id=${taskId}
		AND ${undecided(tx)} ORDER BY (k.state='failed') DESC, k.ordinal DESC LIMIT 1)`;
}

/** The task was made with a check that the owner has not confirmed. The caller holds the task lock. */
export async function unconfirmed(
	tx: TransactionSQL,
	book: Book,
	taskId: string,
) {
	const [held] = await tx`SELECT 1 FROM ledger_task_checks k
		WHERE k.team_id=${book.team} AND k.owner_id=${book.owner} AND k.task_id=${taskId} AND k.fresh
		AND CASE WHEN k.request_id IS NULL THEN k.state<>'confirmed'
			ELSE NOT EXISTS (SELECT 1 FROM ledger_standing_decisions d WHERE d.request_id=k.request_id AND d.status='confirmed') END`;
	return !!held;
}

/** With the request, in the transaction that makes it. */
export async function requestCheck(
	tx: TransactionSQL,
	book: Book,
	taskId: string,
	requestId: string | null,
	fresh?: { schedules?: readonly StandingRecurrence[] | undefined },
) {
	await tx`INSERT INTO ledger_task_checks (id,team_id,owner_id,task_id,request_id,fresh,schedules)
		VALUES (${requestId ?? crypto.randomUUID()},${book.team},${book.owner},${taskId},${requestId},${!!fresh},
			${fresh?.schedules ?? null}::jsonb)`;
}

/** A dropped request is looked at anew when its task is opened again, and then as a one-off. */
export async function renewCheck(
	tx: TransactionSQL,
	book: Book,
	taskId: string,
) {
	if (!(await unconfirmed(tx, book, taskId))) return;
	await tx`UPDATE ledger_task_checks k SET state='queued', version=version+1, attempts=0, failure=NULL, request_id=NULL,
		schedules=NULL, agent=NULL, task_version=NULL, duplicate_check=NULL, document=NULL, assignee=NULL,
		assignee_generation=NULL, reason=NULL, lease=NULL, lease_until=NULL
		WHERE k.team_id=${book.team} AND k.owner_id=${book.owner} AND k.task_id=${taskId} AND k.fresh
		AND NOT (${undecided(tx)})`;
}

/** The owner still is one, as `lockOwner` asks before a check begins. Nobody could be shown the findings otherwise. */
function owned(sql: SQL, owner: SQL.Query<unknown>) {
	return sql`EXISTS (SELECT 1 FROM principals p JOIN principal_roles o ON o.principal_id=p.id
		WHERE p.id=${owner} AND p.disabled_at IS NULL AND o.role='owner')`;
}

/** A pending standing request without findings from before checks, or from an older host, is checked too. */
export async function adoptRequests(sql: SQL, team: string) {
	await sql`INSERT INTO ledger_task_checks (id,team_id,owner_id,task_id,request_id,fresh)
		SELECT r.id,r.team_id,r.owner_id,r.task_id,r.id,false FROM ledger_standing_requests r
		JOIN ledger_tasks t ON t.team_id=r.team_id AND t.owner_id=r.owner_id AND t.id=r.task_id
		WHERE r.team_id=${team} AND t.status='open' AND t.standing_request_id IS NULL AND ${owned(sql, sql`r.owner_id`)}
		AND NOT EXISTS (SELECT 1 FROM ledger_standing_decisions d WHERE d.request_id=r.id)
		AND NOT EXISTS (SELECT 1 FROM ledger_standing_reviews v WHERE v.request_id=r.id)
		AND NOT EXISTS (SELECT 1 FROM ledger_task_checks k WHERE k.id=r.id)
		ON CONFLICT DO NOTHING`;
}

function columns(sql: SQL) {
	return sql`k.id, k.team_id AS team, k.owner_id AS owner, k.task_id AS "taskId", k.request_id AS "requestId",
		k.fresh, k.schedules, k.state, k.version, k.attempts, k.lease::text AS lease,
		coalesce(k.lease_until > clock_timestamp(), false) AS live, k.runner_scope AS scope, k.runner_pid AS pid,
		k.task_version AS "taskVersion", k.assignee, k.assignee_generation AS "assigneeGeneration"`;
}

/** What a coordinator still has to look at, oldest first. */
export async function dueChecks(sql: SQL, team: string): Promise<CheckRow[]> {
	return sql.begin(
		(tx) => tx`SELECT ${columns(tx)} FROM ledger_task_checks k
		JOIN ledger_tasks t ON t.team_id=k.team_id AND t.owner_id=k.owner_id AND t.id=k.task_id
		WHERE k.team_id=${team} AND k.state IN ('queued','running') AND t.status='open' AND ${undecided(tx)}
		AND ${owned(tx, tx`k.owner_id`)} ORDER BY k.ordinal`,
	);
}

/** Lock it after its task. */
export async function lockCheck(tx: TransactionSQL, id: string) {
	const [row]: (CheckRow & { open: boolean })[] =
		await tx`SELECT ${columns(tx)}, ${undecided(tx)} AS open
		FROM ledger_task_checks k WHERE k.id=${id} FOR UPDATE OF k`;
	return row;
}

/** The request was dropped: whoever still looks at it, here or in another process, loses the lease. */
export async function dropCheck(tx: TransactionSQL, requestId: string) {
	await tx`UPDATE ledger_task_checks SET state='cancelled', version=version+1, lease=NULL, lease_until=NULL,
		failure=NULL WHERE request_id=${requestId} AND state<>'cancelled'`;
}

/** The findings of a standing request are its own row; here only that they are there. */
export async function markReviewed(
	tx: TransactionSQL,
	requestId: string,
	reason?: string,
) {
	await tx`UPDATE ledger_task_checks SET state='reviewed', version=version+1, lease=NULL, lease_until=NULL,
		failure=NULL, reason=${reason ?? null} WHERE request_id=${requestId} AND state IN ('queued','running','failed')`;
}
