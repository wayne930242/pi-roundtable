import type { Migration } from "../../db/migrations.ts";
import {
	occurrenceMigration,
	pausedForMigration,
	pauseMigration,
} from "./schedule-occurrences.ts";

export const scheduleTables: Migration = {
	name: "schedules",
	up: async (sql) => {
		await sql`
			CREATE TABLE IF NOT EXISTS schedules (
				id bigserial PRIMARY KEY,
				channel_key text NOT NULL,
				mode text NOT NULL,
				title text NOT NULL,
				prompt text NOT NULL,
				recurrence text NOT NULL,
				next_run timestamptz NOT NULL,
				created_by_id text NOT NULL,
				created_by_name text NOT NULL,
				created_at timestamptz NOT NULL DEFAULT now(),
				last_run timestamptz,
				last_status text
			)`;
		// Schedules made before tiers existed were the owner's.
		await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS created_tier text NOT NULL DEFAULT 'owner'`;
		await sql`CREATE INDEX IF NOT EXISTS schedules_next_run ON schedules (next_run)`;
		await sql`CREATE INDEX IF NOT EXISTS schedules_channel ON schedules (channel_key)`;
	},
};

/** The migrations of the schedule store, in the order they run. */
export const SCHEDULE_MIGRATIONS: readonly Migration[] = [
	scheduleTables,
	{
		name: "schedules-precheck",
		up: async (sql) => {
			await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS precheck text`;
		},
	},
	{
		name: "schedules-precheck-script",
		up: async (sql) => {
			await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS precheck_script text`;
		},
	},
	{
		// Scripts saved before have none, and their tools are checked when they next run.
		name: "schedules-precheck-tools",
		up: async (sql) => {
			await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS precheck_tools text`;
		},
	},
	{
		// Schedules made before have none: their turns keep the runtime's default time limit.
		name: "schedules-time-limit",
		up: async (sql) => {
			await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS time_limit_minutes integer`;
		},
	},
	occurrenceMigration,
	pauseMigration,
	pausedForMigration,
	{
		name: "schedules-helper-handoff",
		up: async (sql) => {
			await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS helper_handoff boolean NOT NULL DEFAULT false`;
		},
	},
];
