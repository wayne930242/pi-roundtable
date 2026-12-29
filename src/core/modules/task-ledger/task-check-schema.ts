import type { Migration } from "../../db/migrations.ts";

export const taskChecksMigration: Migration = {
	name: "task-checks",
	async up(sql) {
		// One look of the coordinator at one request. A row is written once and never repeated for the
		// same request; its state says whether a turn has it. A task without a row predates checks.
		await sql`CREATE TABLE IF NOT EXISTS ledger_task_checks (
			id text PRIMARY KEY,
			team_id text NOT NULL,
			owner_id text NOT NULL,
			task_id text NOT NULL,
			-- Null for a one-off task, whose decision is kept here. A standing request keeps its own.
			request_id text UNIQUE REFERENCES ledger_standing_requests (id) ON DELETE CASCADE,
			-- The task was made with this check and starts nobody before the owner confirmed it.
			fresh boolean NOT NULL,
			schedules jsonb CHECK (jsonb_typeof(schedules)='array'),
			state text NOT NULL DEFAULT 'queued'
				CHECK (state IN ('queued','running','failed','reviewed','confirmed','cancelled')),
			version integer NOT NULL DEFAULT 1 CHECK (version > 0),
			attempts integer NOT NULL DEFAULT 0,
			failure text CHECK (failure IN ('unavailable','unfinished')),
			lease uuid,
			lease_until timestamptz,
			runner_scope text,
			runner_pid integer,
			agent text,
			task_version integer,
			duplicate_check text,
			document text,
			assignee text,
			assignee_generation text,
			reason text,
			decision jsonb,
			ordinal bigint GENERATED ALWAYS AS IDENTITY,
			created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			FOREIGN KEY (team_id,owner_id,task_id) REFERENCES ledger_tasks (team_id,owner_id,id)
				ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
			CHECK ((state='running') = (lease IS NOT NULL)),
			CHECK ((state='failed') = (failure IS NOT NULL)),
			CHECK ((assignee IS NULL) = (assignee_generation IS NULL))
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_task_checks_task ON ledger_task_checks (team_id,owner_id,task_id)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_task_checks_due ON ledger_task_checks (team_id) WHERE state IN ('queued','running')`;
	},
};
