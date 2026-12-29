import type { SQL, TransactionSQL } from "bun";
import { type Actor, generation, type LedgerHost } from "./access.ts";
import { workerProgress } from "./draft-progress.ts";
import {
	type LedgerTask,
	TaskLedgerError,
	type TaskSession,
	type TaskSummary,
} from "./ledger.ts";
import { standingAssignment, standingReview } from "./standing-review.ts";
import type { TaskCheck } from "./task-check-port.ts";
import { openCheck } from "./task-check-records.ts";

export interface TaskRow {
	id: string;
	version: number;
	title: string;
	description: string;
	status: TaskSummary["status"];
	standing_request_id: string | null;
	standing_pending?: boolean;
	standing_decision?: boolean;
	standing_review?: string | null;
	task_check?: TaskCheck | null;
	admitted_branch?: boolean;
	next_run?: Date | null;
	next_run_zone?: string | null;
	assignee: string | null;
	assignee_generation: string | null;
	assignment_version: number;
	handoff: string;
	progress: string;
	work: NonNullable<TaskSummary["work"]> | null;
	created_at: Date;
	updated_at: Date;
}

/** Message alias m. A copied handoff is not a delivery without its scoped spent receipt. */
export function deliveryName(
	tx: TransactionSQL,
	actor: Actor,
	task: SQL.Query<unknown>,
	open = tx`true`,
) {
	return tx`CASE WHEN ${actor.agent === null} AND ${open} AND m.role='handoff' AND starts_with(m.body, 'Incoming task Webhook.') THEN (
		SELECT h.name FROM ledger_turn_requests r
		JOIN ledger_task_inbox i ON i.dispatched=r.lease
		JOIN ledger_task_webhooks h ON h.id=i.hook_id
		WHERE r.conversation_id=m.conversation_id AND r.dispatch_turn_id=m.turn_id
		AND h.team_id=${actor.team} AND h.owner_id=${actor.owner} AND h.task_id=${task}
		ORDER BY i.ordinal LIMIT 1
	) END`;
}

interface LinkRow {
	conversation_id: string;
	session_agent: string;
	at: Date;
}

export interface LiveLink extends TaskRow, LinkRow {
	campaign_enabled: boolean;
	campaign_document: string | null;
	campaign_brief_version: number | null;
	link_version: number;
}

type OptionalLink = LinkRow | { conversation_id: null; session_agent: null };
type Brief = Pick<TaskSummary, "title" | "description" | "handoff">;

/** Same projection for detail, progress receipts and the search predicate. A repeat
 * confirmation is already private to its link even before the first dispatch. */
export function pinnedBrief(
	tx: TransactionSQL,
	actor: Extract<Actor, { manager: false }>,
) {
	// A legacy link may never acquire a campaign pin. For a secondary
	// standing work link, a missing confirmation must not expose live edits.
	const standing = tx`t.standing_request_id IS NOT NULL AND t.work IS NOT NULL
		AND e.conversation_id IS DISTINCT FROM t.work->'initial'->>'conversationId' AND e.campaign_brief_version IS NULL`;
	return tx`SELECT jsonb_build_object('title', coalesce(c.title, ''),
		'description', coalesce(c.description, CASE WHEN ${standing}
			THEN (SELECT d.settings->>'document' ${standingAssignment(tx)}) ELSE e.campaign_document END, ''),
		'handoff', coalesce(c.handoff, '')) AS brief
		FROM ledger_events e JOIN ledger_tasks t ON t.team_id=e.team_id AND t.owner_id=e.owner_id AND t.id=e.task_id
		LEFT JOIN ledger_campaigns c USING (conversation_id)
		WHERE e.team_id = ${actor.team} AND e.owner_id = ${actor.owner} AND e.task_id = ${actor.taskId}
		AND e.conversation_id = ${actor.conversationId}
		AND (c.conversation_id IS NOT NULL OR e.campaign_document IS NOT NULL OR (${standing}))`;
}

export function link(
	taskId: string,
	row: LinkRow & { assignment_version: number },
): TaskSession {
	return {
		taskId,
		conversationId: row.conversation_id,
		agent: row.session_agent,
		assignmentVersion: row.assignment_version,
		createdAt: row.at,
	};
}

/** An undecided request, or only one the coordinator has already drafted for the owner's decision. */
function pending(
	tx: TransactionSQL,
	actor: Actor,
	taskId?: string,
	drafted = false,
) {
	return tx`EXISTS (SELECT 1 FROM ledger_standing_requests r
		WHERE r.team_id=${actor.team} AND r.owner_id=${actor.owner}
		AND r.task_id=${taskId === undefined ? tx`t.id` : tx`${taskId}`}
		AND NOT EXISTS (SELECT 1 FROM ledger_standing_decisions d WHERE d.request_id=r.id)
		${drafted ? tx`AND EXISTS (SELECT 1 FROM ledger_standing_reviews v WHERE v.request_id=r.id)` : tx``})`;
}

function summary(
	actor: Actor,
	t: TaskRow,
	sessions: TaskSummary["sessions"][number][],
	progress: string,
	pinned?: Brief | null,
) {
	const initial = t.work?.initial;
	const receiving =
		!actor.manager && initial?.assignmentVersion === t.assignment_version;
	return {
		id: t.id,
		version: t.version,
		status: t.status,
		...(actor.manager && t.standing_request_id && { standing: true as const }),
		...(actor.agent === null &&
			t.standing_pending && { standingPending: true as const }),
		...(actor.agent === null &&
			t.standing_pending &&
			t.standing_decision && { standingDecision: true as const }),
		...(actor.agent === null && t.task_check && { check: t.task_check }),
		...(actor.agent === null &&
			t.standing_review && { standingReview: t.standing_review }),
		...(actor.agent === null &&
			t.standing_request_id && { nextRun: t.next_run ?? null }),
		...(actor.agent === null &&
			t.next_run &&
			t.next_run_zone && { nextRunZone: t.next_run_zone }),
		title: pinned?.title ?? (receiving ? "" : t.title),
		description:
			pinned?.description ?? (receiving ? initial.document : t.description),
		assignee: t.assignee,
		assignmentVersion: t.assignment_version,
		handoff: pinned?.handoff ?? (receiving ? "" : t.handoff),
		progress,
		...(actor.agent === null && t.work && { work: t.work }),
		...(actor.agent === null &&
			t.admitted_branch && { admittedBranch: true as const }),
		createdAt: t.created_at,
		updatedAt: t.updated_at,
		sessions,
	};
}

/** Use the same predicate on a read and on the row that a change locks. PostgreSQL rechecks it
 * after waiting on a concurrent assignment. An opaque id alone never confers access. */
export function visible(tx: TransactionSQL, actor: Actor) {
	const book = tx`t.team_id = ${actor.team} AND t.owner_id = ${actor.owner}`;
	if (actor.manager) return book;
	return tx`${book} AND t.id = ${actor.taskId}
		AND t.assignee = ${actor.agent} AND t.assignee_generation = ${actor.generation}
		AND EXISTS (SELECT 1 FROM ledger_events grant_event
			WHERE grant_event.team_id = t.team_id AND grant_event.owner_id = t.owner_id
			AND grant_event.task_id = t.id AND grant_event.assignment_version = t.assignment_version
			AND grant_event.session_agent = t.assignee AND grant_event.conversation_id = ${actor.conversationId})`;
}

/** The task row is locked until this history is read, including on a write's return path. */
export async function detail(
	tx: TransactionSQL,
	actor: Actor,
	task: TaskRow,
): Promise<LedgerTask> {
	const scope = actor.manager
		? tx``
		: tx`AND assignment_version = ${task.assignment_version} AND (
			conversation_id = ${actor.conversationId} OR version IN (
				SELECT version FROM (${workerProgress(tx, actor, task.id)}) notes))`;
	const rows: (LedgerTask["history"][number] &
		OptionalLink & { assignment_version: number })[] = await tx`
		SELECT version, at, agent, change, conversation_id, session_agent, assignment_version
		FROM ledger_events
		WHERE team_id = ${actor.team} AND owner_id = ${actor.owner} AND task_id = ${task.id} ${scope}
		ORDER BY version`;
	const last = actor.manager
		? undefined
		: rows.findLast((row) => row.change.kind === "progress")?.change;
	if (actor.agent === null && task.standing_request_id) {
		const [next] = await tx`SELECT ${standingFields(tx)} FROM ledger_tasks t
			WHERE t.team_id=${actor.team} AND t.owner_id=${actor.owner} AND t.id=${task.id}`;
		task.next_run = next?.next_run;
		task.next_run_zone = next?.next_run_zone;
		task.standing_review = next?.standing_review;
		task.admitted_branch = next?.admitted_branch;
	} else if (actor.agent === null && task.status === "open") {
		const [row] = await tx`SELECT ${pending(tx, actor, task.id)} AS pending,
			${pending(tx, actor, task.id, true)} AS decision,
			${openCheck(tx, tx`${task.id}`, actor, true)} AS task_check`;
		task.task_check = row?.task_check;
		task.standing_pending = row?.pending;
		task.standing_decision = row?.decision;
	}
	const [pin]: { brief: Brief }[] = actor.manager
		? []
		: await pinnedBrief(tx, actor);
	return {
		...summary(
			actor,
			task,
			rows.flatMap((row) => (row.conversation_id ? [link(task.id, row)] : [])),
			actor.manager
				? task.progress
				: last?.kind === "progress"
					? last.text
					: "",
			pin?.brief,
		),
		history: rows
			.filter((row) => actor.manager || row.change.kind === "progress")
			.map(({ version, at, agent, change }) => ({
				version,
				at,
				agent,
				change,
			})),
	};
}

/** A schedule can start a branch before its first manual handoff. Neither a
 * reserved link nor a spent timing proves that the outing was admitted. */
export function admittedBranch(tx: TransactionSQL) {
	return tx`CASE WHEN t.standing_request_id IS NOT NULL AND t.work->>'source' IS NOT NULL
		AND t.work->'initial' IS NULL THEN EXISTS (
			SELECT 1 FROM ledger_events e JOIN ledger_campaigns c USING (conversation_id)
			WHERE e.team_id=t.team_id AND e.owner_id=t.owner_id AND e.task_id=t.id
		) ELSE false END`;
}

function standingFields(tx: TransactionSQL) {
	return tx`${standingReview(tx)}, ${admittedBranch(tx)} AS admitted_branch, (SELECT min(next_run) FROM ledger_standing_schedules
		WHERE request_id=t.standing_request_id AND assignment_version=t.assignment_version AND t.status='open') AS next_run,
		(SELECT settings->>'timeZone' FROM ledger_standing_decisions WHERE request_id=t.standing_request_id) AS next_run_zone`;
}

export interface TaskPosition {
	at: string;
	id: string;
	snapshot: string;
}

/** Whether the row version was committed when page one was read. Ledger writes use top-level
 * transactions, whose xids the snapshot lists while they are open. Compare xid ages against
 * the snapshot's upper bound to handle the 32-bit xmin wraparound. */
function committedBy(
	tx: TransactionSQL,
	xmin: SQL.Query<unknown>,
	snapshot: string,
) {
	return tx`AND age(${xmin}) > age(pg_snapshot_xmax(${snapshot}::pg_snapshot)::xid)
		AND ${xmin} NOT IN (SELECT pg_snapshot_xip(${snapshot}::pg_snapshot)::xid)`;
}

/** A later commit can have an earlier now(). Keep only task revisions committed at page
 * one, never old contents or grants. */
function afterPosition(tx: TransactionSQL, { at, id, snapshot }: TaskPosition) {
	return tx`AND t.updated_at <= ${at}::timestamptz
		AND (t.updated_at < ${at}::timestamptz OR t.id > ${id})
		${committedBy(tx, tx`t.xmin`, snapshot)}`;
}

/** One snapshot for the task, search match and session links, even when an assignment races it. */
export async function listTasks(
	tx: TransactionSQL,
	actor: Actor,
	query: string,
	status: TaskSummary["status"] | null,
	previews: boolean,
	page?: { limit: number; after?: TaskPosition },
) {
	const include = actor.manager && previews;
	// Messages and result files are only inserted. A later page sees those of page one, for hits and previews.
	const asOf = (xmin: SQL.Query<unknown>) =>
		page?.after ? committedBy(tx, xmin, page.after.snapshot) : tx``;
	// Match only the fields this actor may read, including through the search oracle.
	const brief = actor.manager
		? tx`concat_ws(E'\\n', t.title, t.description, t.handoff)`
		: tx`CASE
		WHEN pin.brief IS NOT NULL THEN concat_ws(E'\\n', pin.brief->>'title', pin.brief->>'description', pin.brief->>'handoff')
		WHEN (t.work->'initial'->>'assignmentVersion')::integer = t.assignment_version THEN t.work->'initial'->>'document'
		ELSE concat_ws(E'\\n', t.title, t.description, t.handoff) END`;
	const timing =
		actor.agent === null
			? tx`, (t.status='open' AND t.standing_request_id IS NULL AND ${pending(tx, actor)}) AS standing_pending,
			(t.status='open' AND t.standing_request_id IS NULL AND ${pending(tx, actor, undefined, true)}) AS standing_decision,
			CASE WHEN t.status='open' THEN ${openCheck(tx, tx`t.id`, actor)} END AS task_check,
			${standingFields(tx)}`
			: tx``;
	const notes = actor.manager
		? tx``
		: tx`WITH notes AS (${workerProgress(tx, actor, actor.taskId)})`;
	const progress = actor.manager
		? tx`t.progress`
		: tx`coalesce((SELECT note FROM notes ORDER BY version DESC LIMIT 1), '')`;
	const history = actor.manager
		? tx`EXISTS (
			SELECT 1 FROM ledger_events e WHERE e.team_id = t.team_id AND e.owner_id = t.owner_id AND e.task_id = t.id
			AND (strpos(lower(concat_ws(E'\n', e.change->>'text', e.change->>'title', e.change->>'description', e.change->>'handoff')), lower(${query})) > 0
				OR EXISTS (
					SELECT 1 FROM ledger_messages m WHERE m.conversation_id = e.conversation_id ${asOf(tx`m.xmin`)}
					AND (strpos(lower(m.body), lower(${query})) > 0 OR EXISTS (
						SELECT 1 FROM ledger_result_files f WHERE f.message_id = m.id ${asOf(tx`f.xmin`)}
						AND strpos(lower(f.name), lower(${query})) > 0
					))
				))
		)`
		: tx`EXISTS (SELECT 1 FROM notes WHERE strpos(lower(note), lower(${query})) > 0)`;
	const matches = tx`${notes} SELECT t.*, ${progress} AS shown_progress ${timing} ${actor.manager ? tx`` : tx`, pin.brief`} FROM ledger_tasks t
		${actor.manager ? tx`` : tx`LEFT JOIN (${pinnedBrief(tx, actor)}) pin ON true`}
		WHERE ${visible(tx, actor)} AND (${status}::text IS NULL OR t.status = ${status})
			${page?.after ? afterPosition(tx, page.after) : tx``}
			AND (strpos(lower(concat_ws(E'\n', ${brief}, ${progress}, t.assignee)), lower(${query})) > 0 OR ${history})`;
	// Count at most one extra task. Neither the lookahead nor off-page tasks need sessions.
	const selected = page
		? tx`SELECT hit.*, count(*) OVER () > ${page.limit} AS more,
			to_char(hit.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS boundary,
			coalesce(${page.after?.snapshot ?? null}::text, pg_current_snapshot()::text) AS snapshot
			FROM (${matches} ORDER BY t.updated_at DESC, t.id LIMIT ${page.limit + 1}) hit
			ORDER BY hit.updated_at DESC, hit.id LIMIT ${page.limit}`
		: matches;
	const rows: (TaskRow & { brief?: Brief | null; shown_progress: string } & (
			| { more: true; boundary: string; snapshot: string }
			| { more?: false }
		) &
		((LinkRow & { session_version: number }) | { conversation_id: null }) &
		(
			| {
					preview_at: Date;
					excerpt: string;
					webhook_name: string | null;
					messages: number;
					file_name: string | null;
			  }
			| { preview_at: null }
		))[] = await tx`
		SELECT t.*, s.conversation_id, s.session_agent, s.assignment_version AS session_version, s.at, p.*
		FROM (${selected}) t LEFT JOIN ledger_events s
			ON s.team_id = t.team_id AND s.owner_id = t.owner_id AND s.task_id = t.id
			AND s.conversation_id IS NOT NULL AND (${actor.manager} OR s.conversation_id = ${actor.manager ? null : actor.conversationId})
		LEFT JOIN LATERAL (
			SELECT m.at AS preview_at, left(m.body, 160) AS excerpt,
				${deliveryName(tx, actor, tx`s.task_id`)} AS webhook_name,
				(SELECT count(*)::int FROM ledger_messages n WHERE n.conversation_id = s.conversation_id ${asOf(tx`n.xmin`)}) AS messages,
				(SELECT f.name FROM ledger_result_files f WHERE f.message_id = m.id ${asOf(tx`f.xmin`)} ORDER BY f.slot LIMIT 1) AS file_name
			FROM ledger_messages m WHERE ${include} AND m.conversation_id = s.conversation_id ${asOf(tx`m.xmin`)}
			ORDER BY m.ordinal DESC LIMIT 1
		) p ON true
		ORDER BY t.updated_at DESC, t.id, s.version`;
	const tasks = new Map<string, ReturnType<typeof summary>>();
	for (const row of rows) {
		let item = tasks.get(row.id);
		if (!item) {
			item = summary(actor, row, [], row.shown_progress, row.brief);
			tasks.set(row.id, item);
		}
		if (!row.conversation_id) continue;
		const session = link(row.id, {
			...row,
			assignment_version: row.session_version,
		});
		if (!include || !row.preview_at) item.sessions.push(session);
		else
			item.sessions.push({
				...session,
				preview: {
					text: row.excerpt,
					...(row.webhook_name !== null && { webhookName: row.webhook_name }),
					at: row.preview_at,
					count: row.messages,
					...(row.file_name !== null && { fileName: row.file_name }),
				},
			});
	}
	const last = rows.at(-1);
	return {
		tasks: [...tasks.values()],
		next: last?.more
			? { at: last.boundary, id: last.id, snapshot: last.snapshot }
			: undefined,
	};
}

/** Execution lookup, not a way to browse old transcripts. Archive and reassignment both revoke it. */
export async function currentSession(
	tx: TransactionSQL,
	actor: Actor,
	id: string,
	lock: "read" | "write" = "read",
) {
	const [row]: LiveLink[] = await tx`
		SELECT t.*, s.conversation_id, s.session_agent, s.at, s.campaign_enabled, s.campaign_document, s.campaign_brief_version, s.version AS link_version
		FROM ledger_tasks t JOIN ledger_events s ON s.team_id = t.team_id AND s.owner_id = t.owner_id
			AND s.task_id = t.id AND s.assignment_version = t.assignment_version AND s.session_agent = t.assignee
		WHERE ${visible(tx, actor)} AND t.status = 'open' AND s.conversation_id = ${id}
		${lock === "write" ? tx`FOR UPDATE OF t` : tx`FOR SHARE OF t`}`;
	return row;
}

/** A manager can see old links, but may run only the currently assigned generation. */
export async function managerSession(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	id: string,
	lock: "read" | "write" = "read",
) {
	if (!actor.manager) throw new TaskLedgerError("denied");
	const row = await currentSession(tx, actor, id, lock);
	if (
		!row ||
		(await generation(tx, host, actor.team, row.session_agent)) !==
			row.assignee_generation
	)
		return undefined;
	return row;
}
