import type { Migration } from "../../db/migrations.ts";

export const ledgerMigration: Migration = {
	name: "tasks",
	async up(sql) {
		await sql`
			CREATE TABLE IF NOT EXISTS ledger_tasks (
				team_id text NOT NULL,
				owner_id text NOT NULL,
				id text NOT NULL,
				version integer NOT NULL DEFAULT 1 CHECK (version > 0),
				title text NOT NULL,
				description text NOT NULL,
				status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'archived')),
				assignee text,
				assignee_generation text,
				assignment_version integer NOT NULL DEFAULT 1 CHECK (assignment_version BETWEEN 1 AND version),
				handoff text NOT NULL DEFAULT '',
				progress text NOT NULL DEFAULT '',
				created_at timestamptz NOT NULL DEFAULT now(),
				updated_at timestamptz NOT NULL DEFAULT now(),
				PRIMARY KEY (team_id, owner_id, id),
				CHECK ((assignee IS NULL) = (assignee_generation IS NULL))
			)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_tasks_recent
			ON ledger_tasks (team_id, owner_id, updated_at DESC, id)`;
		// A session is the durable link allocated by one particular newSession event.
		// No uniqueness on the task or agent alone, and no runtime state stored here.
		await sql`
			CREATE TABLE IF NOT EXISTS ledger_events (
				team_id text NOT NULL,
				owner_id text NOT NULL,
				task_id text NOT NULL,
				version integer NOT NULL,
				at timestamptz NOT NULL,
				agent text,
				change jsonb NOT NULL,
				conversation_id text UNIQUE,
				session_agent text,
				assignment_version integer NOT NULL CHECK (assignment_version BETWEEN 1 AND version),
				PRIMARY KEY (team_id, owner_id, task_id, version),
				-- The host moves a team's tables one at a time in the same transaction.
				FOREIGN KEY (team_id, owner_id, task_id) REFERENCES ledger_tasks (team_id, owner_id, id)
					DEFERRABLE INITIALLY DEFERRED,
				CHECK (change ? 'kind' AND (change->>'kind' = 'newSession') = (conversation_id IS NOT NULL)),
				CHECK ((conversation_id IS NULL) = (session_agent IS NULL))
			)`;
	},
};
