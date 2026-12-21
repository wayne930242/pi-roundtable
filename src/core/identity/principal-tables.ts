import type { SQL } from "bun";

/** The tables of principals, their identities, and their roles. */
export const PRINCIPAL_TABLES = async (sql: SQL): Promise<void> => {
	await sql`
		CREATE TABLE IF NOT EXISTS principals (
			id text PRIMARY KEY,
			display_name text NOT NULL,
			pronouns text CHECK (pronouns IN ('he', 'she', 'they')),
			locale text,
			time_zone text,
			created_at timestamptz NOT NULL DEFAULT now(),
			disabled_at timestamptz,
			last_seen_at timestamptz,
			last_tier text CHECK (last_tier IN ('member', 'admin', 'owner'))
		)`;
	await sql`
		CREATE TABLE IF NOT EXISTS principal_identities (
			provider text NOT NULL,
			subject text NOT NULL,
			principal_id text NOT NULL REFERENCES principals (id) ON DELETE CASCADE,
			linked_at timestamptz NOT NULL DEFAULT now(),
			source text NOT NULL CHECK (source IN ('config', 'cli', 'jit', 'legacy')),
			PRIMARY KEY (provider, subject)
		)`;
	await sql`
		CREATE INDEX IF NOT EXISTS principal_identities_principal
		ON principal_identities (principal_id)`;
	await sql`
		CREATE TABLE IF NOT EXISTS principal_roles (
			principal_id text NOT NULL REFERENCES principals (id) ON DELETE CASCADE,
			role text NOT NULL CHECK (role IN ('member', 'admin', 'owner')),
			source text NOT NULL CHECK (source IN ('config', 'cli')),
			granted_at timestamptz NOT NULL DEFAULT now(),
			PRIMARY KEY (principal_id, role)
		)`;
};

/**
 * Whether the person of a carried-over principal's 0.8 id may still claim it: its own migration,
 * so a database whose principals table an earlier build made gets the column too.
 */
export const PRINCIPALS_CLAIMABLE = async (sql: SQL): Promise<void> => {
	await sql`ALTER TABLE principals ADD COLUMN IF NOT EXISTS claimable boolean NOT NULL DEFAULT false`;
};

/** Links a plugin declares: their own source, beside the four the tables were made with. It accepts `self` too, so a rerun on a database that holds self links does not fail. */
export const PRINCIPAL_PLUGIN_LINKS = async (sql: SQL): Promise<void> => {
	await sql`ALTER TABLE principal_identities DROP CONSTRAINT IF EXISTS principal_identities_source_check`;
	await sql`
		ALTER TABLE principal_identities ADD CONSTRAINT principal_identities_source_check
		CHECK (source IN ('config', 'plugin', 'cli', 'jit', 'legacy', 'self'))`;
};

/** Links people make themselves through `IDENTITY_LINKS`: their own source, beside the five before it. */
export const PRINCIPAL_SELF_LINKS = async (sql: SQL): Promise<void> => {
	await sql`ALTER TABLE principal_identities DROP CONSTRAINT IF EXISTS principal_identities_source_check`;
	await sql`
		ALTER TABLE principal_identities ADD CONSTRAINT principal_identities_source_check
		CHECK (source IN ('config', 'plugin', 'cli', 'jit', 'legacy', 'self'))`;
};

/** A disable and re-enable can happen between two checks, even on another
 * host. Keep a private revision on the row already locked by lockOwner. */
export const PRINCIPAL_DISABLE_REVISION = async (sql: SQL): Promise<void> => {
	await sql`ALTER TABLE principals ADD COLUMN IF NOT EXISTS disable_revision uuid`;
	await sql`CREATE OR REPLACE FUNCTION principal_disabled() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			NEW.disable_revision := gen_random_uuid();
			RETURN NEW;
		END $$`;
	await sql`CREATE OR REPLACE TRIGGER principal_disable_revision BEFORE UPDATE OF disabled_at ON principals
		FOR EACH ROW WHEN (OLD.disabled_at IS NULL AND NEW.disabled_at IS NOT NULL)
		EXECUTE FUNCTION principal_disabled()`;
};

/** Which linked account represents each person (`PROFILES.choose`): only the choice, never a name or a picture address. */
export const PRINCIPAL_PROFILE_CHOICES = async (sql: SQL): Promise<void> => {
	await sql`
		CREATE TABLE IF NOT EXISTS principal_profile_choices (
			principal_id text PRIMARY KEY REFERENCES principals (id) ON DELETE CASCADE,
			provider text NOT NULL,
			chosen_at timestamptz NOT NULL DEFAULT now()
		)`;
};
