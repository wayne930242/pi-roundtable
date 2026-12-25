import type { Migration } from "pi-roundtable";

/** A guest has neither a principal nor a link. A new invitation after End has a new id. */
export const guestsMigration: Migration = {
	name: "web-space-guests",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_space_guests (
			team_id text NOT NULL, id text NOT NULL CHECK (id LIKE 'guest:%'),
			address text NOT NULL, canonical text NOT NULL, invited_by text NOT NULL,
			invited_at timestamptz NOT NULL DEFAULT now(), lapses_at timestamptz NOT NULL DEFAULT now() + interval '336 hours',
			sub text, name text, bound_at timestamptz, ended_at timestamptz,
			CHECK ((bound_at IS NULL) = (sub IS NULL)),
			PRIMARY KEY (team_id,id)
		)`;
		await sql`CREATE UNIQUE INDEX IF NOT EXISTS web_space_guest_address ON web_space_guests
			(team_id,canonical) WHERE ended_at IS NULL`;
		await sql`CREATE UNIQUE INDEX IF NOT EXISTS web_space_guest_account ON web_space_guests
			(team_id,sub) WHERE ended_at IS NULL`;
		await sql`CREATE TABLE IF NOT EXISTS web_space_guest_sessions (
			id_hash text PRIMARY KEY, team_id text NOT NULL, guest_id text NOT NULL, address text NOT NULL,
			made_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now() + interval '720 hours',
			FOREIGN KEY (team_id,guest_id) REFERENCES web_space_guests(team_id,id) DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_space_guest_by_person ON web_space_guest_sessions (team_id,guest_id)`;
		// End deletes the session. Keep a notice for that guest's own browser, not another tab's guest.
		await sql`CREATE TABLE IF NOT EXISTS web_space_guest_endings (
			id_hash text PRIMARY KEY, team_id text NOT NULL, guest_id text NOT NULL, expires_at timestamptz NOT NULL
		)`;
	},
};
