import type { Migration } from "../../db/migrations.ts";

export const todoAssignmentsMigration: Migration = {
	name: "todo-assignments",
	async up(sql) {
		// A missing first assignment is unknown, including after a newer writer
		// reassigns a legacy item. Never reconstruct it from the current assignee.
		await sql`CREATE TABLE IF NOT EXISTS ledger_todo_assignments (
			item_id text NOT NULL REFERENCES ledger_todos (id),
			assignment_version integer NOT NULL CHECK (assignment_version > 0),
			at timestamptz NOT NULL,
			actor_kind text NOT NULL CHECK (actor_kind IN ('owner','coordinator','worker')),
			agent text,
			previous_assignee text,
			assignee text NOT NULL,
			PRIMARY KEY (item_id, assignment_version),
			CHECK ((assignment_version = 1) = (previous_assignee IS NULL)),
			CHECK ((actor_kind = 'owner') = (agent IS NULL)),
			CHECK (actor_kind <> 'worker' OR (assignment_version = 1 AND agent = assignee))
		)`;
	},
};

export const todoCompletionsMigration: Migration = {
	name: "todo-completion-campaign",
	async up(sql) {
		// The original campaign is not proof of where a carried item finished.
		// Older writers and standalone item turns leave this association absent.
		await sql`ALTER TABLE ledger_todos ADD COLUMN IF NOT EXISTS completion_conversation_id text
			REFERENCES ledger_campaigns (conversation_id) CHECK (completion_conversation_id IS NULL OR result IS NOT NULL)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_todo_results ON ledger_todos
			(conversation_id, completed_at DESC, ordinal DESC) WHERE result IS NOT NULL`;
	},
};

export const campaignTodosMigration: Migration = {
	name: "campaign-todos",
	async up(sql) {
		// The immutable event of the admitted campaign owns every descendant, even
		// across a team move. No backfill from messages, runs or closed campaigns.
		await sql`CREATE TABLE IF NOT EXISTS ledger_todos (
			id text PRIMARY KEY,
			conversation_id text NOT NULL REFERENCES ledger_campaigns (conversation_id),
			ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
			created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			activity_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			title text NOT NULL CHECK (title <> ''),
			version integer NOT NULL DEFAULT 1 CHECK (version > 0),
			assignee text NOT NULL,
			assignee_generation text NOT NULL,
			assignment_version integer NOT NULL DEFAULT 1 CHECK (assignment_version BETWEEN 1 AND version),
			assigned_after bigint NOT NULL DEFAULT 0,
			progress jsonb NOT NULL DEFAULT '{"status":"pending"}' CHECK (
				progress ? 'status' AND progress->>'status' IN ('pending','working','blocked','waiting')),
			thread_id text UNIQUE,
			result text CHECK (result <> ''),
			completed_at timestamptz,
			CHECK ((completed_at IS NULL) = (result IS NULL)),
			UNIQUE (conversation_id, id)
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_todos_by_campaign ON ledger_todos (conversation_id, ordinal DESC)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_open_todos ON ledger_todos (conversation_id, ordinal DESC) WHERE result IS NULL`;
		await sql`CREATE TABLE IF NOT EXISTS ledger_todo_dependencies (
			conversation_id text NOT NULL,
			item_id text NOT NULL,
			prerequisite text NOT NULL CHECK (prerequisite <> item_id),
			PRIMARY KEY (item_id, prerequisite),
			FOREIGN KEY (conversation_id, item_id) REFERENCES ledger_todos (conversation_id, id),
			FOREIGN KEY (conversation_id, prerequisite) REFERENCES ledger_todos (conversation_id, id)
		)`;
		// A consumed start never replays after a crash or a later reassignment.
		await sql`CREATE TABLE IF NOT EXISTS ledger_todo_starts (
			item_id text NOT NULL REFERENCES ledger_todos (id),
			request_id uuid NOT NULL,
			agent text NOT NULL,
			live boolean NOT NULL DEFAULT true,
			runner_scope text,
			runner_pid integer NOT NULL,
			PRIMARY KEY (item_id, request_id)
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_todo_live ON ledger_todo_starts (item_id) WHERE live`;
		await sql`CREATE TABLE IF NOT EXISTS ledger_todo_comments (
			id text PRIMARY KEY,
			thread_id text NOT NULL REFERENCES ledger_todos (thread_id),
			ordinal bigint GENERATED ALWAYS AS IDENTITY,
			agent text,
			body text NOT NULL CHECK (body <> ''),
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			UNIQUE (thread_id, ordinal)
		)`;
	},
};
