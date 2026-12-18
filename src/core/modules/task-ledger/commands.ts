import type { TransactionSQL } from "bun";
import { type Actor, generation, type LedgerHost } from "./access.ts";
import {
	type LedgerTask,
	type TaskChange,
	TaskLedgerError,
	type TaskSummary,
} from "./ledger.ts";
import { currentSession, detail, type TaskRow, visible } from "./reads.ts";
import { checkTiming, type ScheduledOpening } from "./standing-dispatch.ts";
import { standingReview } from "./standing-review.ts";
import { projectTask, type TaskProjection } from "./status-store.ts";
import { transition } from "./transitions.ts";

export function text(value: string): string {
	if (
		typeof value !== "string" ||
		value.includes("\0") ||
		!value.isWellFormed()
	)
		throw new TaskLedgerError("invalid");
	return value;
}

/** Snapshot only the event's own fields before any await. Extra properties must not reach history. */
export function command(input: TaskChange): TaskChange {
	const kind = input?.kind;
	switch (kind) {
		case "edit":
			return {
				kind,
				title: text(input.title),
				description: text(input.description),
			};
		case "assign":
			return {
				kind,
				agent: input.agent === null ? null : text(input.agent),
				handoff: text(input.handoff ?? ""),
			};
		case "progress":
			return { kind, text: text(input.text) };
		case "newSession":
		case "complete":
		case "archive":
		case "reopen":
			return { kind };
		default:
			throw new TaskLedgerError("invalid");
	}
}

type Change = LedgerTask["history"][number]["change"];

async function appendEvent(
	tx: TransactionSQL,
	actor: Actor,
	row: TaskRow | undefined,
	change: Change,
	link?: {
		id: string;
		campaigns: boolean;
		document?: string;
		briefVersion?: number;
	},
) {
	if (!row) throw new TaskLedgerError("conflict");
	await tx`
		INSERT INTO ledger_events (team_id, owner_id, task_id, version, at, agent, change,
			assignment_version, conversation_id, session_agent, campaign_enabled, campaign_document, campaign_brief_version)
		VALUES (${actor.team}, ${actor.owner}, ${row.id}, ${row.version},
			${row.updated_at}, ${actor.agent}, ${change}::jsonb, ${row.assignment_version},
			${link?.id ?? null}, ${link ? row.assignee : null}, ${link?.campaigns ?? false}, ${link?.document ?? null}, ${link?.briefVersion ?? null})`;
	return row;
}

async function assignment(
	tx: TransactionSQL,
	host: LedgerHost,
	team: string,
	agent: string | null,
) {
	if (agent === null) return null;
	const id = await generation(tx, host, team, agent);
	if (!id) throw new TaskLedgerError("invalid");
	return id;
}

export async function createTask(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	input: Pick<TaskSummary, "title" | "description" | "assignee">,
	work?: { source?: string },
) {
	if (!actor.manager || (work && actor.agent !== null))
		throw new TaskLedgerError("denied");
	const assigned = await assignment(tx, host, actor.team, input.assignee);
	return detail(tx, actor, await insertTask(tx, actor, input, assigned, work));
}

export async function deferTask(
	tx: TransactionSQL,
	actor: Actor,
	title: string,
	description: string,
) {
	// Keep the source locked through insertion. A reassignment that won the lock revokes this grant.
	if (actor.manager || !(await currentSession(tx, actor, actor.conversationId)))
		throw new TaskLedgerError("denied");
	const draft = await insertTask(
		tx,
		actor,
		{ title, description, assignee: null },
		null,
	);
	return draft.id;
}

async function insertTask(
	tx: TransactionSQL,
	actor: Actor,
	input: Pick<TaskSummary, "title" | "description" | "assignee">,
	assigned: string | null,
	work?: { source?: string },
) {
	const { title, description, assignee } = input;
	const [row]: TaskRow[] = await tx`
		INSERT INTO ledger_tasks (team_id, owner_id, id, title, description, assignee, assignee_generation, work)
		VALUES (${actor.team}, ${actor.owner}, ${crypto.randomUUID()}, ${title}, ${description}, ${assignee}, ${assigned}, ${work ?? null}::jsonb)
		RETURNING *`;
	return appendEvent(tx, actor, row, { kind: "create", ...input });
}

/** A timing authorizes its pinned assignment, not a particular later task
 * revision. Multiple due slots can therefore open without invalidating one
 * another. Leave the draft and its manual initial confirmation untouched.
 * The caller checks the live definition and owner before committing the link. */
export async function scheduledLink(
	tx: TransactionSQL,
	actor: Actor,
	taskId: string,
	id: string,
	assignmentVersion: number,
	timing: ScheduledOpening,
) {
	if (!actor.manager || actor.agent !== null)
		throw new TaskLedgerError("denied");
	const { request, slot, due, document } = timing;
	const [task]: TaskRow[] =
		await tx`SELECT * FROM ledger_tasks t WHERE ${visible(tx, actor)}
		AND t.id=${taskId} AND t.standing_request_id=${request} AND t.assignment_version=${assignmentVersion} FOR UPDATE`;
	if (!task) throw new TaskLedgerError("denied");
	transition(task.status, "newSession", actor.manager);
	// Closing a task revokes pending starts. Before this reservation exists,
	// projectTask has no lease it can invalidate, so check for a reopen here.
	if (task.version > timing.observedVersion) {
		const [reopened] =
			await tx`SELECT 1 FROM ledger_events WHERE team_id=${actor.team}
			AND owner_id=${actor.owner} AND task_id=${taskId} AND version>${timing.observedVersion}
			AND change->>'kind'='reopen' LIMIT 1`;
		if (reopened) throw new TaskLedgerError("denied");
	}
	await checkTiming(tx, timing);
	const [row]: TaskRow[] =
		await tx`UPDATE ledger_tasks SET version=version+1,updated_at=clock_timestamp()
		WHERE standing_request_id=${request} RETURNING *`;
	const { version } = await appendEvent(
		tx,
		actor,
		row,
		{ kind: "newSession" },
		{ id, campaigns: true, document },
	);
	await tx`INSERT INTO ledger_standing_dispatches (conversation_id,request_id,slot,due_at)
		VALUES (${id},${request},${slot},${due})`;
	return { result: { version }, changed: false };
}

/** Authorization, version and the event are one transaction. */
export async function applyChange(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	id: string,
	version: number,
	change: TaskChange,
	opening?: {
		conversationId: string;
		assignmentVersion: number;
		again: boolean;
		confirmStandingOnce?: string;
		from?: string;
	},
	standingRequestId?: string,
) {
	const review = opening && !opening.again ? tx`, ${standingReview(tx)}` : tx``;
	const [task]: TaskRow[] = await tx`
		SELECT t.* ${review} FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id = ${id} FOR UPDATE`;
	if (!task) throw new TaskLedgerError("not-found");
	if (task.version !== version) throw new TaskLedgerError("conflict");
	const kind = change.kind;
	if (
		opening &&
		(kind !== "newSession" || !actor.manager || actor.agent !== null)
	)
		throw new TaskLedgerError("denied");
	const status = transition(task.status, kind, actor.manager);
	let projection: TaskProjection | undefined;
	let repeatBrief: { document: string; briefVersion?: number } | undefined;
	if (
		kind === "assign" ||
		kind === "complete" ||
		kind === "archive" ||
		kind === "reopen"
	)
		projection = { kind, assignment: task.assignment_version };
	else if (change.kind === "edit" && change.title !== task.title)
		projection = { kind: "rename" };
	// Like a run's generation check, serialize card writes with archive/restore. Lock the
	// outgoing definition even on reassignment; its absence must not prevent closing a task.
	if (projection && task.assignee)
		await tx`SELECT 1 FROM agents WHERE guild_id = ${actor.team} AND name = ${task.assignee} FOR SHARE`;
	if (change.kind === "assign") {
		task.assignee = change.agent;
		task.assignee_generation = await assignment(
			tx,
			host,
			actor.team,
			change.agent,
		);
		task.assignment_version = version + 1;
		task.handoff = change.handoff ?? "";
		task.progress = "";
	} else if (change.kind === "newSession") {
		// A legacy link would silently bypass the standing board at dispatch.
		if (
			task.standing_request_id &&
			(!host.campaigns || !host.server.team.taskConversation?.withSubmission)
		)
			throw new TaskLedgerError("denied");
		// Ordinary drafts require an actual first dispatch before a repeat.
		// A standing confirmation also authorizes a fresh outing when the
		// initial link was stopped before dispatch or predates campaigns.
		const initial = task.work?.initial;
		// Slot zero retains the confirmed assignment and brief revision even
		// after all timings expire or are removed. Never read a later edit.
		if (opening?.again && task.standing_request_id) {
			[repeatBrief] =
				await tx`SELECT d.settings->>'document' AS document, s.brief_version AS "briefVersion"
				FROM ledger_standing_decisions d JOIN ledger_standing_schedules s USING(request_id)
				WHERE d.request_id=${task.standing_request_id} AND d.status='confirmed'
				AND s.slot=0 AND s.assignment_version=${task.assignment_version} AND d.settings->>'assignee'=${task.assignee}`;
		}
		if (opening?.from !== undefined) {
			// The closed outing, not an arbitrary prepared link, must still belong
			// to this assignment. An owner message cannot first-start a draft.
			if (!opening.again || !host.campaigns)
				throw new TaskLedgerError("conflict");
			const [source] =
				await tx`SELECT 1 FROM ledger_events e JOIN ledger_campaign_closings x USING (conversation_id)
				WHERE e.team_id=${actor.team} AND e.owner_id=${actor.owner} AND e.task_id=${id}
				AND e.conversation_id=${opening.from} AND e.session_agent=${task.assignee}
				AND e.assignment_version=${task.assignment_version}`;
			if (!source) throw new TaskLedgerError("conflict");
			if (task.work && !initial && !repeatBrief)
				throw new TaskLedgerError("conflict");
		} else if (opening?.again) {
			if (!host.campaigns || !initial) throw new TaskLedgerError("conflict");
			if (task.standing_request_id) {
				if (!repeatBrief) throw new TaskLedgerError("conflict");
			} else {
				if (
					initial.assignmentVersion !== task.assignment_version ||
					!(
						await tx`SELECT 1 FROM ledger_campaigns WHERE conversation_id = ${initial.conversationId}`
					).length
				)
					throw new TaskLedgerError("conflict");
				repeatBrief = { document: task.description };
			}
		} else if (
			opening
				? !task.work || initial
				: task.work &&
					(!initial || initial.assignmentVersion === task.assignment_version)
		)
			throw new TaskLedgerError("conflict");
		if (opening && task.assignment_version !== opening.assignmentVersion)
			throw new TaskLedgerError("conflict");
		if (
			!task.assignee ||
			(await assignment(tx, host, actor.team, task.assignee)) !==
				task.assignee_generation
		)
			throw new TaskLedgerError("invalid");
		const document = repeatBrief?.document ?? task.description;
		if (
			opening &&
			opening.from === undefined &&
			(!document.trim() || Buffer.byteLength(document) > 1024 * 1024)
		)
			throw new TaskLedgerError("invalid");
		if (opening && !opening.again) {
			if ((task.standing_review ?? undefined) !== opening.confirmStandingOnce)
				throw new TaskLedgerError("conflict");
			task.work = {
				...task.work,
				initial: {
					conversationId: opening.conversationId,
					assignmentVersion: opening.assignmentVersion,
					agent: task.assignee,
					version,
					document: task.description,
				},
			};
			// As at assignment, previous notes remain in manager history, not the worker brief.
			task.progress = "";
		}
	} else if (change.kind === "edit") {
		task.title = change.title;
		task.description = change.description;
		if (standingRequestId) {
			if (actor.agent !== null || task.standing_request_id)
				throw new TaskLedgerError("conflict");
			task.standing_request_id = standingRequestId;
			// An old assignment note is not part of the newly confirmed document.
			task.handoff = "";
		}
	} else if (change.kind === "progress") task.progress = change.text;
	const [row]: TaskRow[] = await tx`
		UPDATE ledger_tasks t SET status = ${status}, version = version + 1, updated_at = clock_timestamp(),
			title = ${task.title}, description = ${task.description}, assignee = ${task.assignee},
			assignee_generation = ${task.assignee_generation}, assignment_version = ${task.assignment_version},
			handoff = ${task.handoff}, progress = ${task.progress}, standing_request_id = ${task.standing_request_id},
			work = ${opening ? tx`${task.work}::jsonb` : tx`t.work`}
		WHERE ${visible(tx, actor)} AND t.id = ${id} AND t.version = ${version}
		RETURNING *`;
	const recorded = await appendEvent(
		tx,
		actor,
		row,
		change,
		kind === "newSession"
			? {
					id: opening?.conversationId ?? crypto.randomUUID(),
					campaigns: host.campaigns === true,
					...repeatBrief,
				}
			: undefined,
	);
	const result = await detail(tx, actor, recorded);
	const changed = projection
		? await projectTask(tx, actor, id, projection)
		: false;
	return { result, changed };
}
