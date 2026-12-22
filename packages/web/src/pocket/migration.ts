import type { Migration } from "pi-roundtable";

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
			archived_at timestamptz,
			created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
			updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
			PRIMARY KEY (team_id, owner_id, id)
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_page ON web_pocket_notes
			(team_id, owner_id, (archived_at IS NOT NULL), pinned DESC, updated_at DESC, id DESC)`;
		// The link doubles as the immutable request receipt. No task fields or note content cross the boundary.
		await sql`CREATE TABLE IF NOT EXISTS web_pocket_links (
			team_id text NOT NULL, owner_id text NOT NULL, request_id uuid NOT NULL,
			note_id uuid NOT NULL, task_id text NOT NULL, task_version integer NOT NULL,
			from_task boolean NOT NULL, linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, request_id),
			FOREIGN KEY (team_id, owner_id, note_id) REFERENCES web_pocket_notes (team_id, owner_id, id)
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_by_note ON web_pocket_links (team_id, owner_id, note_id)`;
		await sql`CREATE INDEX IF NOT EXISTS web_pocket_by_task ON web_pocket_links (team_id, owner_id, task_id)`;
	},
};
