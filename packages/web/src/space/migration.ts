import type { Migration } from "pi-roundtable";

// A host moves a team's tables one at a time in one transaction, so a reference between a team's rows
// is checked when that commits.

/** Spaces: what they are made of, what is kept in them, and what was done to them. Building one deletes no row here. */
export const spacesMigration: Migration = {
	name: "web-spaces",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_spaces (
			team_id text NOT NULL, owner_id text NOT NULL, id uuid NOT NULL,
			name text NOT NULL CHECK (name <> ''),
			cloth text NOT NULL CHECK (cloth IN ('pine','wine','ink','bark')),
			named jsonb, -- a name given by hand, and the newest version then: {"name", "after"}
			cur integer NOT NULL CHECK (cur > 0), -- the live version
			rev bigint NOT NULL DEFAULT 1, -- goes up with every change of it or its records
			archived_at timestamptz,
			stopped jsonb, -- what archiving it paused and whom it removed
			created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, id),
			UNIQUE (team_id, id) -- its address names no owner
		)`;
		await sql`CREATE TABLE IF NOT EXISTS web_space_versions (
			team_id text NOT NULL, owner_id text NOT NULL, space_id uuid NOT NULL,
			n integer NOT NULL CHECK (n > 0),
			name text NOT NULL CHECK (name <> ''), -- what the Space was called and how it looked with it
			cloth text NOT NULL CHECK (cloth IN ('pine','wine','ink','bark')),
			def jsonb NOT NULL CHECK (jsonb_typeof(def) = 'object'),
			say text NOT NULL, plan_id uuid,
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, space_id, n),
			FOREIGN KEY (team_id, owner_id, space_id) REFERENCES web_spaces (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE TABLE IF NOT EXISTS web_space_code (
			team_id text NOT NULL, owner_id text NOT NULL,
			hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'), -- sha256, what a custom part names it by
			html text NOT NULL, css text NOT NULL, js text NOT NULL, tests jsonb NOT NULL,
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, hash)
		)`;
		await sql`CREATE TABLE IF NOT EXISTS web_space_records (
			team_id text NOT NULL, owner_id text NOT NULL, id uuid NOT NULL,
			space_id uuid NOT NULL, kind text NOT NULL,
			at timestamptz NOT NULL, -- when it happened, as its writer says
			vals jsonb NOT NULL CHECK (jsonb_typeof(vals) = 'object'),
			version integer NOT NULL DEFAULT 1 CHECK (version > 0),
			by_id text NOT NULL, by_name text NOT NULL, -- who wrote it: a principal, or a knight
			via text NOT NULL CHECK (via IN ('page','knight')),
			gone_at timestamptz, -- removed, and there to be put back
			made_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, id),
			FOREIGN KEY (team_id, owner_id, space_id) REFERENCES web_spaces (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_space_by_kind ON web_space_records
			(team_id, owner_id, space_id, kind, at DESC)`;
		// The host's own copy of numbers it reads elsewhere, one a day.
		await sql`CREATE TABLE IF NOT EXISTS web_space_series (
			team_id text NOT NULL, owner_id text NOT NULL,
			source text NOT NULL, series text NOT NULL, day date NOT NULL,
			value double precision NOT NULL CHECK (value > '-Infinity' AND value < 'Infinity'), -- NaN is above both
			at timestamptz NOT NULL DEFAULT clock_timestamp(), -- when it was fetched
			PRIMARY KEY (team_id, owner_id, source, series, day)
		)`;
		await sql`CREATE TABLE IF NOT EXISTS web_space_shares (
			team_id text NOT NULL, owner_id text NOT NULL, space_id uuid NOT NULL,
			person_id text NOT NULL,
			since timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, space_id, person_id),
			FOREIGN KEY (team_id, owner_id, space_id) REFERENCES web_spaces (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_space_shared ON web_space_shares (team_id, person_id)`;
		// What was said with the Builder. A Space that is not made yet has no id.
		await sql`CREATE TABLE IF NOT EXISTS web_space_turns (
			team_id text NOT NULL, owner_id text NOT NULL, id uuid NOT NULL,
			space_id uuid, seq bigint GENERATED ALWAYS AS IDENTITY,
			kind text NOT NULL CHECK (kind IN ('me','say','plan')),
			state text, base integer, body jsonb NOT NULL, step text, why text,
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, id),
			FOREIGN KEY (team_id, owner_id, space_id) REFERENCES web_spaces (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
		await sql`CREATE INDEX IF NOT EXISTS web_space_talk ON web_space_turns (team_id, owner_id, space_id, seq)`;
		// Written with what the request did, and answered again when the request comes again.
		await sql`CREATE TABLE IF NOT EXISTS web_space_receipts (
			team_id text NOT NULL, person_id text NOT NULL, request_id uuid NOT NULL,
			asked text NOT NULL, -- sha256 of what was asked, so that another request cannot pass for this one
			result jsonb NOT NULL,
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, person_id, request_id)
		)`;
		// Which task a button started.
		await sql`CREATE TABLE IF NOT EXISTS web_space_runs (
			team_id text NOT NULL, owner_id text NOT NULL, space_id uuid NOT NULL,
			el text NOT NULL, task_id text NOT NULL,
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, space_id, task_id),
			FOREIGN KEY (team_id, owner_id, space_id) REFERENCES web_spaces (team_id, owner_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`;
	},
};

/** Large sets of disclosure digests outlive a browser, a build and a host restart. */
export const spaceMarksMigration: Migration = {
	name: "web-space-marks",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_space_marks (
			team_id text NOT NULL, owner_id text NOT NULL, space_id uuid NOT NULL,
			digest text NOT NULL, facts text NOT NULL,
			PRIMARY KEY (team_id, owner_id, space_id, digest),
			FOREIGN KEY (team_id, owner_id, space_id) REFERENCES web_spaces (team_id, owner_id, id) ON DELETE CASCADE
				DEFERRABLE INITIALLY DEFERRED
		)`;
	},
};

/** A knight's draft has its own talk. Existing rows with no Space stay together. */
export const spaceDraftsMigration: Migration = {
	name: "web-space-drafts",
	async up(sql) {
		await sql`ALTER TABLE web_space_turns ADD COLUMN IF NOT EXISTS draft uuid`;
		await sql`CREATE INDEX IF NOT EXISTS web_space_drafts ON web_space_turns
			(team_id, owner_id, draft, seq) WHERE space_id IS NULL`;
		// The lease sweep also drops grants left behind by a pre-draft host.
		await sql`CREATE INDEX IF NOT EXISTS web_space_grants ON web_space_turns
			(team_id) WHERE body ? 'grant'`;
	},
};

/** What the host asked elsewhere for an owner's Spaces: its sources, and runs of his schedules. */
export const spaceActsMigration: Migration = {
	name: "web-space-acts",
	async up(sql) {
		// The lease spans one call. Only a refresh of the newest days advances answered_at.
		await sql`CREATE TABLE IF NOT EXISTS web_space_sources (
			team_id text NOT NULL, owner_id text NOT NULL, source text NOT NULL,
			lease uuid, until timestamptz, -- whoever asks it now, and how long that may take
			asked_at timestamptz NOT NULL,
			answered_at timestamptz,
			batch boolean NOT NULL DEFAULT false, -- the current lease is for older days
			refresh boolean NOT NULL DEFAULT false, -- a press during that lease
			retry jsonb, -- a refused range and the size to try next
			skipped jsonb NOT NULL DEFAULT '{}', -- isolated refusals by day, not successful reads
			PRIMARY KEY (team_id, owner_id, source)
		)`;
		// Which days a source was asked for and answered, whether it had a number or not. Kept up to a week.
		await sql`CREATE TABLE IF NOT EXISTS web_space_source_asks (
			team_id text NOT NULL, owner_id text NOT NULL, source text NOT NULL, lease uuid NOT NULL,
			first_day date NOT NULL, last_day date NOT NULL, series text[] NOT NULL,
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, owner_id, source, lease)
		)`;
		// The last run of a schedule that was asked for in a Space.
		await sql`CREATE TABLE IF NOT EXISTS web_space_asked_runs (
			team_id text NOT NULL, owner_id text NOT NULL, schedule_id bigint NOT NULL,
			request_id uuid NOT NULL,
			at timestamptz NOT NULL, -- when it was asked for: an older one never takes its place
			PRIMARY KEY (team_id, owner_id, schedule_id)
		)`;
		// What a request was about to do to a schedule, noted before it was done: the schedules are not
		// kept here, so a host that stops in between leaves this and no receipt.
		await sql`CREATE TABLE IF NOT EXISTS web_space_asked_acts (
			team_id text NOT NULL, person_id text NOT NULL, request_id uuid NOT NULL,
			asked text NOT NULL, -- as in web_space_receipts
			schedule text NOT NULL, act text NOT NULL CHECK (act IN ('pause','resume','run')),
			at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (team_id, person_id, request_id)
		)`;
	},
};
