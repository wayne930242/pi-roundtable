import type { Migration } from "../../db/migrations.ts";

export const historyMigration: Migration = {
	name: "workspace-history",
	async up(sql) {
		// A newSession event already has a globally unique conversation id and the immutable
		// assignment. Follow that event on team moves instead of duplicating its ownership.
		await sql`
			CREATE TABLE IF NOT EXISTS ledger_messages (
				id text PRIMARY KEY,
				conversation_id text NOT NULL REFERENCES ledger_events (conversation_id)
					DEFERRABLE INITIALLY DEFERRED,
				ordinal bigint GENERATED ALWAYS AS IDENTITY,
				turn_id text NOT NULL,
				open_version integer NOT NULL CHECK (open_version > 0),
				role text NOT NULL CHECK (role IN ('user', 'handoff', 'assistant')),
				body text NOT NULL,
				at timestamptz NOT NULL DEFAULT clock_timestamp(),
				UNIQUE (conversation_id, ordinal)
			)`;
		// A handoff and a human request occupy the same slot. A retry cannot relabel speech.
		await sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_message_turn
			ON ledger_messages (conversation_id, turn_id, (role = 'assistant'))`;
		await sql`
			CREATE TABLE IF NOT EXISTS ledger_result_files (
				id text PRIMARY KEY,
				message_id text NOT NULL REFERENCES ledger_messages (id)
					DEFERRABLE INITIALLY DEFERRED,
				slot integer NOT NULL CHECK (slot >= 0),
				name text NOT NULL,
				data bytea NOT NULL,
				UNIQUE (message_id, slot)
			)`;
	},
};
