import type { TransactionSQL } from "bun";
import { type Actor, generation, type LedgerHost } from "./access.ts";
import {
	type LedgerTask,
	type TaskChange,
	TaskLedgerError,
	type TaskSummary,
} from "./ledger.ts";
import { currentSession, detail, type TaskRow, visible } from "./reads.ts";
import { projectAssignment, projectRename } from "./status-store.ts";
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
) {
	if (!row) throw new TaskLedgerError("conflict");
	const session = change.kind === "newSession";
	await tx`
		INSERT INTO ledger_events (team_id, owner_id, task_id, version, at, agent, change,
			assignment_version, conversation_id, session_agent)
		VALUES (${actor.team}, ${actor.owner}, ${row.id}, ${row.version},
			${row.updated_at}, ${actor.agent}, ${change}::jsonb, ${row.assignment_version},
			${session ? crypto.randomUUID() : null}, ${session ? row.assignee : null})`;
	return row;
}

async function record(
	tx: TransactionSQL,
	actor: Actor,
	row: TaskRow | undefined,
	change: Change,
) {
	return detail(tx, actor, await appendEvent(tx, actor, row, change));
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
) {
	if (!actor.manager) throw new TaskLedgerError("denied");
	const assigned = await assignment(tx, host, actor.team, input.assignee);
	return detail(tx, actor, await insertTask(tx, actor, input, assigned));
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
) {
	const { title, description, assignee } = input;
	const [row]: TaskRow[] = await tx`
		INSERT INTO ledger_tasks (team_id, owner_id, id, title, description, assignee, assignee_generation)
		VALUES (${actor.team}, ${actor.owner}, ${crypto.randomUUID()}, ${title}, ${description}, ${assignee}, ${assigned})
		RETURNING *`;
	return appendEvent(tx, actor, row, { kind: "create", ...input });
}

/** The only writer after creation. Authorization, version and the event are one transaction. */
export async function applyChange(
	tx: TransactionSQL,
	host: LedgerHost,
	actor: Actor,
	id: string,
	version: number,
	change: TaskChange,
) {
	const [task]: TaskRow[] = await tx`
		SELECT t.* FROM ledger_tasks t WHERE ${visible(tx, actor)} AND t.id = ${id} FOR UPDATE`;
	if (!task) throw new TaskLedgerError("not-found");
	if (task.version !== version) throw new TaskLedgerError("conflict");
	const kind = change.kind;
	const status = transition(task.status, kind, actor.manager);
	const renamed = change.kind === "edit" && change.title !== task.title;
	const projectsAssignment =
		kind === "assign" ||
		kind === "complete" ||
		kind === "archive" ||
		kind === "reopen";
	// Like a run's generation check, serialize card writes with archive/restore. Lock the
	// outgoing definition even on reassignment; its absence must not prevent closing a task.
	if ((projectsAssignment || renamed) && task.assignee)
		await tx`SELECT 1 FROM agents WHERE guild_id = ${actor.team} AND name = ${task.assignee} FOR SHARE`;
	const assignmentVersion = task.assignment_version;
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
		if (
			!task.assignee ||
			(await assignment(tx, host, actor.team, task.assignee)) !==
				task.assignee_generation
		)
			throw new TaskLedgerError("invalid");
	} else if (change.kind === "edit") {
		task.title = change.title;
		task.description = change.description;
	} else if (change.kind === "progress") task.progress = change.text;
	const [row]: TaskRow[] = await tx`
		UPDATE ledger_tasks t SET status = ${status}, version = version + 1, updated_at = clock_timestamp(),
			title = ${task.title}, description = ${task.description}, assignee = ${task.assignee},
			assignee_generation = ${task.assignee_generation}, assignment_version = ${task.assignment_version},
			handoff = ${task.handoff}, progress = ${task.progress}
		WHERE ${visible(tx, actor)} AND t.id = ${id} AND t.version = ${version}
		RETURNING *`;
	const result = await record(tx, actor, row, change);
	if (renamed) return { result, changed: await projectRename(tx, actor, id) };
	const changed =
		projectsAssignment &&
		(await projectAssignment(tx, actor, id, assignmentVersion, kind));
	return { result, changed };
}
