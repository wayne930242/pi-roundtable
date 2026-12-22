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

export const workDraftsMigration: Migration = {
	name: "work-drafts",
	async up(sql) {
		// NULL keeps every existing task (including those with multiple links) on its
		// original path. The locator and confirmed snapshot move with the owning task.
		await sql`ALTER TABLE ledger_tasks ADD COLUMN IF NOT EXISTS work jsonb
			CHECK (jsonb_typeof(work) = 'object')`;
	},
};

export const requestsMigration: Migration = {
	name: "turn-requests",
	async up(sql) {
		// Keep the id spent even after settlement. Legacy cards have no association and
		// cannot be stopped by guessing from their status, revision or most recent message.
		await sql`CREATE TABLE IF NOT EXISTS ledger_turn_requests (
			conversation_id text NOT NULL REFERENCES ledger_events (conversation_id),
			request_id uuid NOT NULL,
			admission bigint GENERATED ALWAYS AS IDENTITY,
			lease uuid NOT NULL UNIQUE,
			pending boolean NOT NULL DEFAULT true,
			PRIMARY KEY (conversation_id, request_id)
		)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_pending_turns ON ledger_turn_requests (conversation_id) WHERE pending`;
	},
};

export const draftAdmissionMigration: Migration = {
	name: "draft-admission",
	async up(sql) {
		// Existing requests (including interrupted openings) remain spent, never replayed.
		await sql`ALTER TABLE ledger_turn_requests
			ADD COLUMN IF NOT EXISTS opening_until timestamptz,
			ADD COLUMN IF NOT EXISTS opening_scope text,
			ADD COLUMN IF NOT EXISTS opening_pid integer`;
		await sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_draft_opening
			ON ledger_turn_requests (conversation_id) WHERE opening_until IS NOT NULL`;
	},
};

export const campaignAdmissionMigration: Migration = {
	name: "campaign-admission",
	async up(sql) {
		// No inference from old sessions, messages, cards or leases. Old writers also
		// leave the link on the legacy path. Only repeat drafts need a second confirmation.
		await sql`ALTER TABLE ledger_events
			ADD COLUMN IF NOT EXISTS campaign_enabled boolean NOT NULL DEFAULT false CHECK (NOT campaign_enabled OR conversation_id IS NOT NULL),
			ADD COLUMN IF NOT EXISTS campaign_document text CHECK (campaign_document IS NULL OR campaign_enabled)`;
		await sql`CREATE INDEX IF NOT EXISTS ledger_request_id ON ledger_turn_requests (request_id)`;
		// Ownership and assignment follow the immutable conversation event on team moves.
		await sql`CREATE TABLE IF NOT EXISTS ledger_campaigns (
			conversation_id text PRIMARY KEY,
			request_id uuid NOT NULL,
			message_id text NOT NULL UNIQUE REFERENCES ledger_messages (id),
			started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			brief_version integer NOT NULL CHECK (brief_version > 0),
			title text NOT NULL,
			description text NOT NULL,
			handoff text NOT NULL,
			FOREIGN KEY (conversation_id, request_id) REFERENCES ledger_turn_requests (conversation_id, request_id)
		)`;
	},
};

export const campaignProgressMigration: Migration = {
	name: "campaign-progress",
	async up(sql) {
		// The dispatch witness follows its exact request even on a legacy link.
		// It never changes the campaign row (including its paging snapshot).
		await sql`ALTER TABLE ledger_turn_requests ADD COLUMN IF NOT EXISTS progress_after integer
			CHECK (progress_after > 0)`;
	},
};

export const campaignClosingsMigration: Migration = {
	name: "campaign-closings",
	async up(sql) {
		// A row is the closing. Neither legacy links nor previously answered campaigns
		// acquire one on upgrade. Follow the conversation event through team moves.
		await sql`CREATE TABLE IF NOT EXISTS ledger_campaign_closings (
			conversation_id text PRIMARY KEY REFERENCES ledger_campaigns (conversation_id),
			ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
			closed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			result text NOT NULL CHECK (result <> ''),
			evidence text NOT NULL CHECK (evidence <> ''),
			unfinished jsonb NOT NULL CHECK (jsonb_typeof(unfinished) = 'array')
		)`;
	},
};

export const campaignNumbersMigration: Migration = {
	name: "campaign-dispatch-order",
	async up(sql) {
		// ALTER holds the table lock through commit. Freeze the old dispatch order
		// below zero before any writer (including an older host) can insert again.
		// New admissions already serialize under the task lock, so a late dispatch
		// takes the next place even if its link, request or clock is much older.
		await sql`ALTER TABLE ledger_events ADD COLUMN IF NOT EXISTS campaign_brief_version integer
			CHECK (campaign_brief_version IS NULL OR (campaign_brief_version > 0 AND campaign_document IS NOT NULL))`;
		await sql`ALTER TABLE ledger_campaigns ADD COLUMN IF NOT EXISTS dispatch_order bigint`;
		await sql`CREATE SEQUENCE IF NOT EXISTS ledger_campaign_dispatch_order OWNED BY ledger_campaigns.dispatch_order`;
		await sql`WITH historical AS (
			SELECT c.conversation_id, -row_number() OVER (PARTITION BY e.team_id, e.owner_id, e.task_id
				ORDER BY c.started_at DESC, e.version DESC) AS position
			FROM ledger_campaigns c JOIN ledger_events e USING (conversation_id)
			WHERE c.dispatch_order IS NULL
		) UPDATE ledger_campaigns c SET dispatch_order=h.position FROM historical h
			WHERE c.conversation_id=h.conversation_id`;
		await sql`ALTER TABLE ledger_campaigns ALTER COLUMN dispatch_order SET NOT NULL,
			ALTER COLUMN dispatch_order SET DEFAULT nextval('ledger_campaign_dispatch_order')`;
	},
};

export const runnersMigration: Migration = {
	name: "turn-runners",
	async up(sql) {
		// No backfill: neither the migration host nor a request id proves who ran
		// a legacy lease. An older writer can replace lease without these columns.
		await sql`ALTER TABLE ledger_status_cards
			ADD COLUMN IF NOT EXISTS runner_lease uuid,
			ADD COLUMN IF NOT EXISTS runner_scope text,
			ADD COLUMN IF NOT EXISTS runner_pid integer`;
	},
};

export const statusMigration: Migration = {
	name: "conversation-status",
	async up(sql) {
		// The event owns the team, principal and assignment. Its conversation id survives team moves.
		await sql`
			CREATE TABLE IF NOT EXISTS ledger_status_cards (
				conversation_id text PRIMARY KEY REFERENCES ledger_events (conversation_id),
				status text NOT NULL CHECK (status IN ('running', 'using-tool', 'writing', 'waiting',
					'blocked', 'idle', 'stopped', 'done', 'archived', 'reassigned')),
				revision integer NOT NULL CHECK (revision > 0),
				updated_at timestamptz NOT NULL,
				placement bigint NOT NULL CHECK (placement BETWEEN 1 AND 9007199254740991),
				lease uuid,
				last_sequence bigint NOT NULL CHECK (last_sequence >= 0),
				CHECK (lease IS NULL OR status IN ('running', 'using-tool', 'writing', 'waiting', 'blocked'))
			)`;
	},
};

export const failuresMigration: Migration = {
	name: "turn-failures",
	async up(sql) {
		// Null for a turn that failed before this column, and for any error that is no category.
		// An older host does not clear it, so a reader takes it for a blocked card only.
		await sql`ALTER TABLE ledger_status_cards ADD COLUMN IF NOT EXISTS failure text
			CHECK (failure IN ('timeout'))`;
	},
};
