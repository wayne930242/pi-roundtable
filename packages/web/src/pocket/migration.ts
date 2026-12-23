import type { Migration } from "pi-roundtable";

// A host moves a team's tables one at a time in one transaction, so a reference between a team's rows
// is checked when that commits.

/** The invitation, and what the invited knight proposed. Neither is a change of the note, so its version stays. */
export const pocketKnightsMigration: Migration = {
	name: "web-pocket-knights",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_pocket_knights (
			team_id text NOT NULL, owner_id text NOT NULL, note_id uuid NOT NULL,
			invite uuid NOT NULL, agent text NOT NULL,
			born text NOT NULL, -- the knight's creation time: a later one of the same name was not invited
			read_hash text, -- of the title and body it read last
			invited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, note_id),
			FOREIGN KEY (team_id, owner_id, note_id) REFERENCES web_pocket_notes (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE TABLE IF NOT EXISTS web_pocket_suggestions (
			team_id text NOT NULL, owner_id text NOT NULL, id uuid NOT NULL,
			note_id uuid NOT NULL, invite uuid NOT NULL,
			place integer NOT NULL CHECK (place >= 0),
			old_text text NOT NULL, new_text text NOT NULL, reason text NOT NULL,
			state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','skipped','taken')),
			created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, id),
			FOREIGN KEY (team_id, owner_id, note_id) REFERENCES web_pocket_notes (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_suggested ON web_pocket_suggestions (team_id, owner_id, note_id, state)`;
	},
};

export const pocketMigration: Migration = {
	name: "web-pocket-notes",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_pocket_notes (
			team_id text NOT NULL, owner_id text NOT NULL, id uuid NOT NULL,
			version integer NOT NULL DEFAULT 1 CHECK (version > 0),
			title text NOT NULL DEFAULT '' CHECK (octet_length(title) <= 512),
			body text NOT NULL DEFAULT '' CHECK (octet_length(body) <= 65536),
			color text NOT NULL DEFAULT 'vellum' CHECK (color IN ('vellum','sage','sky','rose','stone')),
			pinned boolean NOT NULL DEFAULT false,
			title_key text COLLATE "C" NOT NULL DEFAULT '', -- what the order of titles goes by (order.ts)
			archived_at timestamptz,
			created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
			updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
			PRIMARY KEY (team_id, owner_id, id)
		)`;
		// One for each wall. PostgreSQL turns "is archived = false" into "archived_at IS NULL", which no
		// index over that expression serves.
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_wall ON web_pocket_notes
			(team_id, owner_id, pinned DESC, updated_at DESC, id DESC) WHERE archived_at IS NULL`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_archive ON web_pocket_notes
			(team_id, owner_id, pinned DESC, updated_at DESC, id DESC) WHERE archived_at IS NOT NULL`;
		// The link doubles as the immutable request receipt. No task fields or note content cross the boundary.
		await sql`CREATE TABLE IF NOT EXISTS web_pocket_links (
			team_id text NOT NULL, owner_id text NOT NULL, request_id uuid NOT NULL,
			note_id uuid NOT NULL, task_id text NOT NULL, task_version integer NOT NULL,
			from_task boolean NOT NULL, linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, request_id),
			FOREIGN KEY (team_id, owner_id, note_id) REFERENCES web_pocket_notes (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_by_note ON web_pocket_links (team_id, owner_id, note_id)`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_by_task ON web_pocket_links (team_id, owner_id, task_id)`;
	},
};

/** What knights did with the notes. A row is written with the change it tells of. */
export const pocketActsMigration: Migration = {
	name: "web-pocket-acts",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_pocket_acts (
			team_id text NOT NULL, owner_id text NOT NULL, id uuid NOT NULL,
			note_id uuid NOT NULL,
			kind text NOT NULL CHECK (kind IN ('create','edit','archive','restore','show')),
			agent text NOT NULL,
			cause text CHECK (cause IN ('schedule','hook','report')), -- what started a turn that no person did
			caller text, -- its name
			place text, -- the conversation of the turn, where the web shows it
			surface text, -- the chat surface of a turn without a place
			turn_id text, -- the turn's id in the history of a task's conversation
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			from_version integer NOT NULL, to_version integer NOT NULL,
			before jsonb, after jsonb, -- the fields an edit changed, and only those
			settled text CHECK (settled IN ('kept','undone')),
			ended boolean NOT NULL DEFAULT false, -- the turn has ended, and reply says how
			reply bigint, -- the room message it ended with; null when it posted nothing
			PRIMARY KEY (team_id, owner_id, id),
			CHECK (ended OR reply IS NULL),
			CHECK (num_nonnulls(before, after) = CASE kind WHEN 'edit' THEN 2 ELSE 0 END),
			FOREIGN KEY (team_id, owner_id, note_id) REFERENCES web_pocket_notes (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_acts_by_place ON web_pocket_acts
			(team_id, owner_id, place, at DESC, id DESC)`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_acts_by_note ON web_pocket_acts
			(team_id, owner_id, note_id, at DESC, id DESC)`;
	},
};
