import type { Migration } from "../../db/migrations.ts";

export const standingRequestsMigration: Migration = {
	name: "standing-requests",
	async up(sql) {
		// An owner can start from the task without any conversation. The host moves
		// team-scoped rows one table at a time, in the same transaction as the task.
		await sql`CREATE TABLE IF NOT EXISTS ledger_standing_requests (
			id text PRIMARY KEY,
			team_id text NOT NULL,
			owner_id text NOT NULL,
			task_id text NOT NULL,
			conversation_id text REFERENCES ledger_campaigns (conversation_id),
			owner_key uuid,
			reason text,
			suggested_schedule text,
			future_work text,
			ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
			created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			FOREIGN KEY (team_id,owner_id,task_id) REFERENCES ledger_tasks (team_id,owner_id,id)
				DEFERRABLE INITIALLY DEFERRED,
			UNIQUE (team_id,owner_id,task_id,owner_key),
			CHECK ((owner_key IS NOT NULL AND reason IS NULL AND suggested_schedule IS NULL AND future_work IS NULL)
				OR (owner_key IS NULL AND conversation_id IS NOT NULL AND coalesce(reason,'') <> ''
					AND coalesce(suggested_schedule,'') <> '' AND coalesce(future_work,'') <> ''))
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_standing_inbox ON ledger_standing_requests (team_id,owner_id,ordinal DESC)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_standing_origin ON ledger_standing_requests (conversation_id) WHERE conversation_id IS NOT NULL`;
		// Both records are immutable. No decision means pending. The primary key
		// spends the original revision once, even if two owner tabs race.
		await sql`CREATE TABLE IF NOT EXISTS ledger_standing_decisions (
			request_id text PRIMARY KEY REFERENCES ledger_standing_requests (id),
			status text NOT NULL CHECK (status IN ('refused','cancelled')),
			decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
		)`;
	},
};
