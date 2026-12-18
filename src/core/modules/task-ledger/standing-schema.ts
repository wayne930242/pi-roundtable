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

export const standingReviewsMigration: Migration = {
	name: "standing-reviews",
	async up(sql) {
		// A separate immutable row keeps the original request's paging snapshot
		// and worker proposal intact. Its global id follows the task on team moves.
		await sql`CREATE TABLE IF NOT EXISTS ledger_standing_reviews (
			request_id text PRIMARY KEY REFERENCES ledger_standing_requests (id),
			agent text NOT NULL,
			generation text NOT NULL,
			task_version integer NOT NULL CHECK (task_version > 0),
			duplicate_check text NOT NULL CHECK (duplicate_check <> ''),
			document text NOT NULL CHECK (document <> '')
		)`;
	},
};

export const standingReviewDraftMigration: Migration = {
	name: "standing-review-draft",
	async up(sql) {
		// Keep text-only reviews intact. A suggestion pins a definition without
		// granting it access or preventing that definition from being deleted.
		await sql`ALTER TABLE ledger_standing_reviews
			ADD COLUMN IF NOT EXISTS schedules jsonb CHECK (jsonb_typeof(schedules)='array' AND jsonb_array_length(schedules)>0),
			ADD COLUMN IF NOT EXISTS assignee text,
			ADD COLUMN IF NOT EXISTS assignee_generation text CHECK ((assignee IS NULL) = (assignee_generation IS NULL))`;
	},
};

export const standingTransferMigration: Migration = {
	name: "standing-transfer",
	async up(sql) {
		// Existing decisions remain terminal. The confirmed payload is immutable,
		// unlike the schedule lifecycle that will consume it.
		await sql`ALTER TABLE ledger_standing_decisions
			ADD COLUMN IF NOT EXISTS settings jsonb,
			DROP CONSTRAINT IF EXISTS ledger_standing_decisions_status_check`;
		await sql`ALTER TABLE ledger_standing_decisions ADD CONSTRAINT ledger_standing_decisions_status_check
			CHECK ((status IN ('refused','cancelled') AND settings IS NULL) OR
				(status='confirmed' AND settings IS NOT NULL AND jsonb_typeof(settings)='object'))`;
		await sql`ALTER TABLE ledger_tasks ADD COLUMN IF NOT EXISTS standing_request_id text UNIQUE
			REFERENCES ledger_standing_decisions (request_id)`;
		// Membership is separate from the immutable admission and original item
		// provenance. These global IDs already follow their parent on team moves.
		await sql`CREATE TABLE IF NOT EXISTS ledger_standing_outings (
			conversation_id text PRIMARY KEY REFERENCES ledger_campaigns (conversation_id),
			request_id text NOT NULL REFERENCES ledger_standing_decisions (request_id)
		)`;
		await sql`ALTER TABLE ledger_todos ADD COLUMN IF NOT EXISTS standing_request_id text
			REFERENCES ledger_standing_decisions (request_id)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_standing_board ON ledger_todos
			(standing_request_id,ordinal DESC) WHERE standing_request_id IS NOT NULL`;
		// Keep the old same-campaign FK for existing edges, including prerequisites
		// completed before transfer. New cross-outing edges require one board.
		await sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_standing_item ON ledger_todos (standing_request_id,id)`;
		await sql`CREATE TABLE IF NOT EXISTS ledger_standing_dependencies (
			request_id text NOT NULL,
			item_id text NOT NULL,
			prerequisite text NOT NULL CHECK (prerequisite <> item_id),
			PRIMARY KEY (item_id,prerequisite),
			FOREIGN KEY (request_id,item_id) REFERENCES ledger_todos (standing_request_id,id),
			FOREIGN KEY (request_id,prerequisite) REFERENCES ledger_todos (standing_request_id,id)
		)`;
	},
};
