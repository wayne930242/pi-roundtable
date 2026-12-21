import type { Migration } from "../../db/migrations.ts";

export const legacyDispatchMigration: Migration = {
	name: "legacy-dispatch-turn",
	async up(sql) {
		// A saved input can precede cancellation. Older requests cannot reliably
		// be matched to inputs by order, so leave their turn ids unknown.
		await sql`ALTER TABLE ledger_turn_requests ADD COLUMN IF NOT EXISTS dispatch_turn_id text`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_dispatched_turns ON ledger_turn_requests
			(conversation_id, dispatch_turn_id) WHERE dispatch_turn_id IS NOT NULL`;
	},
};

export const inboxMigration: Migration = {
	name: "task-inbox",
	async up(sql) {
		// A URL belongs to a book and task, not a definition, assignment or session.
		await sql`CREATE TABLE IF NOT EXISTS ledger_task_webhooks (
			id text PRIMARY KEY, team_id text NOT NULL, owner_id text NOT NULL, task_id text NOT NULL,
			name text NOT NULL, token_hash text NOT NULL, once boolean NOT NULL,
			created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz,
			revoked_at timestamptz, last_used_at timestamptz,
			FOREIGN KEY (team_id,owner_id,task_id) REFERENCES ledger_tasks (team_id,owner_id,id)
				ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_task_hooks_by_task ON ledger_task_webhooks(team_id,owner_id,task_id)`;
		// A preferred link is a hint, not a grant. The dispatch transaction spends the
		// batch on its exact request, independently of how long the model takes to answer.
		await sql`CREATE TABLE IF NOT EXISTS ledger_task_inbox (
			ordinal bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
			hook_id text NOT NULL REFERENCES ledger_task_webhooks(id), payload text NOT NULL,
			received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			preferred text REFERENCES ledger_events(conversation_id),
			dispatched uuid REFERENCES ledger_turn_requests(lease),
			stopped_by uuid REFERENCES ledger_turn_requests(lease),
			CHECK (dispatched IS NULL OR stopped_by IS NULL)
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_task_unread ON ledger_task_inbox(hook_id,ordinal) WHERE dispatched IS NULL AND stopped_by IS NULL`;
		// A status card can be retired while inference is still returning. Keep the
		// queue's actual occupant fenced across reassignment and archive/reopen too.
		await sql`CREATE TABLE IF NOT EXISTS ledger_task_mains (
			team_id text NOT NULL, owner_id text NOT NULL, task_id text NOT NULL,
			lease uuid NOT NULL UNIQUE REFERENCES ledger_turn_requests(lease),
			runner_scope text, runner_pid integer NOT NULL,
			PRIMARY KEY (team_id,owner_id,task_id),
			FOREIGN KEY (team_id,owner_id,task_id) REFERENCES ledger_tasks (team_id,owner_id,id)
				ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED
		)`;
	},
};

export const inboxDispatchedMigration: Migration = {
	name: "task-inbox-dispatched",
	async up(sql) {
		await sql`CREATE INDEX IF NOT EXISTS ledger_task_inbox_dispatched
			ON ledger_task_inbox(dispatched) WHERE dispatched IS NOT NULL`;
	},
};
