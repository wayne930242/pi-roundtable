import type { SQL } from "bun";
import { taskChannel } from "../../domain/task-channel.ts";
import type { draftHost } from "./draft-host.ts";

type Host = Awaited<ReturnType<typeof draftHost>>;

/** Every table that can hold something of a task, apart from the ledger's own. */
const SHARED = [
	"agent_outbox",
	"approval_operations",
	"conversation_modes",
	"conversations",
	"held_actions",
	"roundtable_polls",
	"schedule_occurrences",
	"schedule_runs",
	"schedules",
];

/** Every row of those tables, by table; equal dumps mean that nothing was added, lost or changed. */
export async function dumpTasks(sql: SQL): Promise<Record<string, string[]>> {
	const tables: { name: string }[] =
		await sql`SELECT table_name AS name FROM information_schema.tables
		WHERE table_schema=current_schema() AND table_type='BASE TABLE'
		AND (starts_with(table_name,'ledger_') OR table_name IN ${sql(SHARED)}) ORDER BY 1`;
	const dump: Record<string, string[]> = {};
	for (const { name } of tables) {
		const rows: { row: string }[] =
			await sql`SELECT to_jsonb(t)::text AS row FROM ${sql(name)} t ORDER BY 1`;
		dump[name] = rows.map(({ row }) => row);
	}
	return dump;
}

/**
 * An archived task with a finished campaign and a row in every table that can hold one. The turn
 * is a real one; what it takes weeks or a scheduler to collect is written straight in.
 */
export async function wholeTask(h: Host, team: string, title: string) {
	const { sql, book } = h;
	const created = await book.change(
		await book.create({ title, assignee: "guide" }),
		{ kind: "newSession" },
	);
	const conversation = created.sessions[0]?.conversationId;
	if (!conversation) throw new Error("no conversation");
	const answer = await (await h.open(conversation)).run(`${title}: count them`);
	if (!answer.ok) throw answer.error;
	const open = await book.get(created.id);
	if (!open) throw new Error("no task");
	const task = await book.change(open, { kind: "archive" });
	const channel = taskChannel(conversation);
	const owner = h.speaker.principalId;
	const id = () => crypto.randomUUID();
	const [turn] =
		await sql`SELECT request_id AS request, lease FROM ledger_turn_requests WHERE conversation_id=${conversation}`;
	const [reply] =
		await sql`SELECT id FROM ledger_messages WHERE conversation_id=${conversation} AND role='assistant'`;
	const [first, second, standing, hook, proof] = [id(), id(), id(), id(), id()];
	await sql`INSERT INTO ledger_result_files (id, message_id, slot, name, data)
		VALUES (${id()}, ${reply.id}, 0, ${`${title}.txt`}, '\\x01')`;
	await sql`INSERT INTO ledger_standing_requests (id, team_id, owner_id, task_id, owner_key)
		VALUES (${standing}, ${team}, ${owner}, ${task.id}, ${id()})`;
	await sql`INSERT INTO ledger_standing_reviews (request_id, agent, generation, task_version, duplicate_check, document)
		VALUES (${standing}, 'guide', '1', 1, 'none', ${title})`;
	await sql`INSERT INTO ledger_standing_decisions (request_id, status, settings)
		VALUES (${standing}, 'confirmed', '{"schedules":[],"timeZone":"UTC"}')`;
	await sql`UPDATE ledger_tasks SET standing_request_id=${standing} WHERE id=${task.id}`;
	for (const request of [standing, null])
		await sql`INSERT INTO ledger_task_checks (id, team_id, owner_id, task_id, request_id, fresh, state, document)
			VALUES (${id()}, ${team}, ${owner}, ${task.id}, ${request}, ${request === null}, 'confirmed', ${title})`;
	await sql`INSERT INTO ledger_standing_schedules (request_id, slot, assignment_version, brief_version)
		VALUES (${standing}, 0, 1, 1)`;
	await sql`INSERT INTO ledger_standing_dispatches (conversation_id, request_id, slot, due_at)
		VALUES (${conversation}, ${standing}, 0, now())`;
	await sql`INSERT INTO ledger_standing_outings (conversation_id, request_id) VALUES (${conversation}, ${standing})`;
	for (const item of [first, second])
		await sql`INSERT INTO ledger_todos (id, conversation_id, title, assignee, assignee_generation, thread_id, standing_request_id)
			VALUES (${item}, ${conversation}, ${title}, 'guide', '1', ${`thread-${item}`}, ${standing})`;
	await sql`INSERT INTO ledger_todo_dependencies (conversation_id, item_id, prerequisite)
		VALUES (${conversation}, ${second}, ${first})`;
	await sql`INSERT INTO ledger_standing_dependencies (request_id, item_id, prerequisite)
		VALUES (${standing}, ${second}, ${first})`;
	await sql`INSERT INTO ledger_todo_starts (item_id, request_id, agent, live, runner_pid)
		VALUES (${first}, ${id()}, 'guide', false, 1)`;
	await sql`INSERT INTO ledger_todo_assignments (item_id, assignment_version, at, actor_kind, assignee)
		VALUES (${first}, 1, now(), 'owner', 'guide')`;
	await sql`INSERT INTO ledger_todo_comments (id, thread_id, body) VALUES (${id()}, ${`thread-${first}`}, ${title})`;
	await sql`INSERT INTO ledger_campaign_closings (conversation_id, result, evidence, unfinished)
		VALUES (${conversation}, ${title}, ${title}, '[]')`;
	await sql`INSERT INTO ledger_task_webhooks (id, team_id, owner_id, task_id, name, token_hash, once)
		VALUES (${hook}, ${team}, ${owner}, ${task.id}, ${title}, 'hash', false)`;
	await sql`INSERT INTO ledger_task_inbox (hook_id, payload, preferred, dispatched)
		VALUES (${hook}, ${title}, ${conversation}, ${turn.lease})`;
	await sql`INSERT INTO ledger_approval_origins (proof, turn_id, conversation_id, request_id, team, owner_id,
		task_id, version, assignment_version, agent, birth, speaker)
		VALUES (${proof}, ${id()}, ${conversation}, ${turn.request}, ${team}, ${owner}, ${task.id}, 1, 1, 'guide', '1', ${owner})
		ON CONFLICT DO NOTHING`;
	const [origin] =
		await sql`SELECT proof FROM ledger_approval_origins WHERE conversation_id=${conversation}`;
	await sql`INSERT INTO ledger_approval_receipts (conversation_id, request_id, proof, occurrence)
		VALUES (${conversation}, ${turn.request}, ${origin.proof}, 'done')`;
	const [schedule] =
		await sql`INSERT INTO schedules (channel_key, mode, title, prompt, recurrence, next_run, created_by_id, created_by_name)
		VALUES (${channel}, 'guide', ${title}, ${title}, '{"kind":"once","date":"2099-01-01","time":"09:00"}', '2099-01-01', ${owner}, 'Ada')
		RETURNING id`;
	await sql`INSERT INTO schedule_occurrences (id, schedule_id, definition_id, due, fired, consumed, snapshot, origin, finding)
		VALUES (${id()}, ${schedule.id}, ${id()}, now(), now(), true, '{}', '{}', ${title})`;
	await sql`INSERT INTO schedule_runs (request_id, schedule_id, state) VALUES (${id()}, ${schedule.id}, 'done')`;
	await sql`INSERT INTO conversation_modes (channel) VALUES (${channel}) ON CONFLICT DO NOTHING`;
	await sql`INSERT INTO conversations (key, surface, kind, visibility, title)
		VALUES (${channel}, 'agenttask', 'task', 'shared', ${title}) ON CONFLICT DO NOTHING`;
	await sql`INSERT INTO roundtable_polls (channel_key, starter_principal_id, starter_id, starter_name, starter_tier,
		question, answers, multi, closes_at, status)
		VALUES (${channel}, ${owner}, ${owner}, 'Ada', 'owner', ${title}, '[]', false, now(), 'reported')`;
	await sql`INSERT INTO approval_operations (ref, generation, control_id, source, source_version, scope_id, binding, expires_at, phase)
		VALUES (${id()}, ${id()}, ${id()}, 'tasks', 1, ${channel}, ${title}, now(), 'expired')`;
	return { task, conversation, channel, title, hook, item: first };
}
