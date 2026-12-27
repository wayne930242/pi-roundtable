import type { Migration } from "pi-roundtable";

export const vaultNotesMigration: Migration = {
	name: "web-vault-notes",
	async up(sql) {
		await sql`ALTER TABLE web_pocket_notes ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'text'
			CHECK (kind IN ('text','vault')) CHECK (kind='text' OR body='')`;
		await sql`CREATE TABLE IF NOT EXISTS web_vault_contents (
			team_id text NOT NULL, owner_id text NOT NULL, note_id uuid NOT NULL,
			content_version integer NOT NULL CHECK (content_version > 0),
			host text, place text NOT NULL CHECK (place IN ('bearer','header')), header text,
			write boolean NOT NULL DEFAULT false,
			key_id text, nonce bytea, sealed bytea,
			length integer NOT NULL, lines integer NOT NULL, checks text[] NOT NULL,
			sealed_at timestamptz NOT NULL DEFAULT clock_timestamp(), revoked_at timestamptz,
			CHECK (num_nonnulls(key_id,nonce,sealed)=3 OR
				(revoked_at IS NOT NULL AND num_nonnulls(key_id,nonce,sealed)=0)),
			PRIMARY KEY (team_id, owner_id, note_id),
			FOREIGN KEY (team_id, owner_id, note_id) REFERENCES web_pocket_notes (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
	},
};

export const vaultUsesMigration: Migration = {
	name: "web-vault-uses",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_vault_uses (
			team_id text NOT NULL, owner_id text NOT NULL, id uuid NOT NULL,
			note_id uuid NOT NULL, content_version integer NOT NULL, boot uuid NOT NULL,
			agent text NOT NULL, task_id text, assignment_version integer,
			method text NOT NULL, host text NOT NULL, digest text NOT NULL,
			state text NOT NULL CHECK (state IN ('waiting','sending','declined','expired','dropped','answered','withheld','unknown','failed')),
			why text, http_status integer,
			created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL,
			decided_at timestamptz, sent_at timestamptz, ended_at timestamptz,
			PRIMARY KEY (team_id, owner_id, id),
			FOREIGN KEY (team_id, owner_id, note_id) REFERENCES web_pocket_notes (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_vault_history ON web_vault_uses (team_id,owner_id,note_id,created_at DESC,id DESC)`;
		await sql`CREATE INDEX IF NOT EXISTS web_vault_pending ON web_vault_uses (team_id,owner_id) WHERE state IN ('waiting','sending')`;
	},
};
