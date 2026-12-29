import type { TransactionSQL } from "bun";
import {
	type Actor,
	assignmentGeneration,
	type Book,
	checkNewWork,
	generation,
	type LedgerHost,
} from "./access.ts";
import { retireEditedApprovals } from "./approval-origins.ts";
import type { Opening } from "./draft-admission.ts";
import { witnessEarlierCampaign, workerProgress } from "./draft-progress.ts";
import {
	type LedgerTask,
	TaskLedgerError,
	type TaskLedgerView,
	type TaskSummary,
} from "./ledger.ts";
import type { TaskChange } from "./ledger-port.ts";
import { currentSession, detail, type TaskRow, visible } from "./reads.ts";
import { checkTiming, type ScheduledOpening } from "./standing-dispatch.ts";
import { standingBrief, standingReview } from "./standing-review.ts";
import { projectTask, type TaskProjection } from "./status-store.ts";
import { renewCheck, unconfirmed } from "./task-check-records.ts";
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

export function checkRevision(id: string, version: number) {
	text(id);
	if (!Number.isSafeInteger(version) || version < 1)
		throw new TaskLedgerError("invalid");
}

export function listFilters({
	query = "",
	status,
	previews,
}: Parameters<TaskLedgerView["list"]>[0] = {}) {
	text(query);
	if (
		status !== undefined &&
		!["open", "completed", "archived"].includes(status)
	)
		throw new TaskLedgerError("invalid");
	return { query, status: status ?? null, previews: previews === true };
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

type Author = Book & { agent: string | null };

async function appendEvent(
	tx: TransactionSQL,
	actor: Author,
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
	return assignmentGeneration(tx, host, team, agent);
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
	const draft = await fileUnassigned(tx, actor, title, description);
	return draft.id;
}

export function fileUnassigned(
	tx: TransactionSQL,
	author: Book & { agent: string },
	title: string,
	description: string,
) {
	return insertTask(tx, author, { title, description, assignee: null }, null);
}

async function insertTask(
	tx: TransactionSQL,
	actor: Author,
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

async function checkScheduledOpening(
	tx: TransactionSQL,
	actor: Actor,
	task: TaskRow,
	timing: ScheduledOpening,
) {
	// Closing a task revokes pending starts. Before this reservation exists,
	// projectTask has no lease it can invalidate, so check for a reopen here.
	if (task.version > timing.observedVersion) {
		const [reopened] =
			await tx`SELECT 1 FROM ledger_events WHERE team_id=${actor.team}
			AND owner_id=${actor.owner} AND task_id=${task.id} AND version>${timing.observedVersion}
			AND change->>'kind'='reopen' LIMIT 1`;
		if (reopened) throw new TaskLedgerError("denied");
	}
	await checkTiming(tx, timing);
}

/** Authorization, version and the event are one transaction. A reservation
 * needs only the resulting revision, not a replay of the task's history. */
export function applyChange(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	id: string,
	version: number,
	change: TaskChange,
	opening?: "inbox",
	standingRequestId?: string,
): Promise<{ result: LedgerTask; changed: boolean }>;
export function applyChange(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	id: string,
	version: number,
	change: { kind: "newSession" },
	opening: Opening,
): Promise<{ result: { version: number }; changed: boolean }>;
export async function applyChange(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	id: string,
	version: number,
	change: TaskChange,
	start?: Opening | "inbox",
	standingRequestId?: string,
) {
	const delivery = start === "inbox";
	const opening = delivery ? undefined : start;
	const kind = change.kind;
	if (
		opening &&
		(kind !== "newSession" || !actor.manager || actor.agent !== null)
	)
		throw new TaskLedgerError("denied");
	// A timing pins the assignment rather than a later task revision, so
	// simultaneous due slots do not invalidate each other.
	const timing = opening?.scheduled;
	const grant =
		opening && timing
			? tx`AND t.standing_request_id=${timing.request} AND t.assignment_version=${opening.assignmentVersion}`
			: tx``;
	const review = opening && !opening.again ? tx`, ${standingReview(tx)}` : tx``;
	const [task]: TaskRow[] = await tx`
		SELECT t.* ${review} FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id = ${id} ${grant} FOR UPDATE`;
	if (!task) throw new TaskLedgerError(timing ? "denied" : "not-found");
	if (!timing && task.version !== version)
		throw new TaskLedgerError("conflict");
	const status = transition(task.status, kind, actor.manager);
	if (kind === "newSession" && task.assignee) checkNewWork(host, task.assignee);
	if (kind === "newSession" && (await unconfirmed(tx, actor, id)))
		throw new TaskLedgerError("conflict");
	if (kind === "reopen") await renewCheck(tx, actor, id);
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
		projection = { kind: "rename", managed: !!host.approvalProducer };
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
	} else if (timing) {
		// The reservation checks the live definition and owner before commit.
		await checkScheduledOpening(tx, actor, task, timing);
		repeatBrief = { document: timing.document };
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
		// A changed assignment does not turn a saved standing handoff into
		// an ordinary task. Only a reviewed first start or a bound repeat may
		// create a link, including a new outing from a closed campaign.
		if (task.standing_request_id) {
			if (opening?.again || delivery)
				repeatBrief = await standingBrief(tx, task);
			if (
				task.work &&
				(delivery ? !repeatBrief : !opening || (opening.again && !repeatBrief))
			)
				throw new TaskLedgerError("conflict");
		}
		if (delivery) {
			// A webhook may start a successor, never approve or replace a work
			// draft. The campaign reader pins the original document for this assignment.
			if (actor.agent !== null || (task.work && !initial && !repeatBrief))
				throw new TaskLedgerError("denied");
		} else if (opening?.from !== undefined) {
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
			if (!task.standing_request_id) {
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
			(await generation(tx, host, actor.team, task.assignee)) !==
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
			// A schedule may have dispatched first. Keep its progress, never an
			// owner's draft note. The manual confirmation is not a second cutoff.
			const [latest] = task.standing_request_id
				? await tx`${workerProgress(tx, actor, id)} ORDER BY version DESC LIMIT 1`
				: [];
			task.progress = latest?.note ?? "";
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
	} else if (change.kind === "progress") {
		if (task.work) await witnessEarlierCampaign(tx, actor, task);
		task.progress = change.text;
	}
	// Scheduled links never rewrite the draft or its manual confirmation.
	const fields = timing
		? tx``
		: tx`, status = ${status}, title = ${task.title}, description = ${task.description}, assignee = ${task.assignee},
			assignee_generation = ${task.assignee_generation}, assignment_version = ${task.assignment_version},
			handoff = ${task.handoff}, progress = ${task.progress}, standing_request_id = ${task.standing_request_id},
			work = ${opening ? tx`${task.work}::jsonb` : tx`t.work`}`;
	const [row]: TaskRow[] = await tx`
		UPDATE ledger_tasks t SET version = version + 1, updated_at = clock_timestamp() ${fields}
		WHERE ${visible(tx, actor)} AND t.id = ${id} AND t.version = ${task.version}
		RETURNING *`;
	const recorded = await appendEvent(
		tx,
		actor,
		row,
		change,
		kind === "newSession"
			? {
					id: opening?.conversationId ?? crypto.randomUUID(),
					campaigns: !!timing || host.campaigns === true,
					...repeatBrief,
				}
			: undefined,
	);
	if (opening && timing) {
		await tx`INSERT INTO ledger_standing_dispatches (conversation_id,request_id,slot,due_at)
			VALUES (${opening.conversationId},${timing.request},${timing.slot},${timing.due})`;
		return { result: { version: recorded.version }, changed: false };
	}
	const result = await detail(tx, actor, recorded);
	if (kind === "edit" && host.approvalProducer)
		await retireEditedApprovals(
			tx,
			actor,
			id,
			result.sessions.map((s) => s.conversationId),
		);
	const changed = projection
		? await projectTask(tx, actor, id, projection)
		: false;
	return { result, changed };
}
