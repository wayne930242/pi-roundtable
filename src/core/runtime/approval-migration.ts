import type { Migration } from "../db/migrations.ts";

/** Separate from the replaceable channel snapshot. No legacy row identifies
 * an occurrence, proves its audience or carries its execution binding. */
export const approvalOperationsMigration: Migration = {
	name: "approval-operations-v1",
	async up(sql) {
		await sql`
			CREATE TABLE IF NOT EXISTS approval_operations (
				ref uuid PRIMARY KEY,
				generation uuid NOT NULL UNIQUE,
				control_id uuid NOT NULL UNIQUE,
				predecessor uuid UNIQUE REFERENCES approval_operations(ref),
				source text NOT NULL CHECK (btrim(source) <> ''),
				source_version integer NOT NULL CHECK (source_version > 0),
				scope_id text NOT NULL,
				binding text NOT NULL,
				expires_at timestamptz NOT NULL,
				phase text NOT NULL DEFAULT 'open',
				decision jsonb,
				decision_xid xid8,
				stop jsonb,
				dispatched boolean NOT NULL DEFAULT false,
				CHECK ((decision IS NULL) = (decision_xid IS NULL)),
				CHECK (CASE
					WHEN phase IN ('open','cancelled') THEN decision IS NULL
					WHEN phase = 'declined' THEN decision IS NOT NULL AND decision->>'choice' = 'decline'
					WHEN phase IN ('stale','withdrawn','expired') AND decision IS NULL THEN true
					ELSE decision IS NOT NULL AND decision->>'choice' = 'approve'
				END IS TRUE),
				CHECK (CASE
					WHEN phase IN ('open','queued','declined','stale','withdrawn','expired') THEN NOT dispatched AND stop IS NULL
					WHEN phase = 'cancelled' THEN NOT dispatched AND stop IS NOT NULL
					WHEN phase = 'stopped' THEN dispatched OR stop IS NOT NULL
					WHEN phase = 'dispatched' THEN dispatched AND stop IS NULL
					WHEN phase = 'stopping' THEN dispatched AND stop IS NOT NULL
					WHEN phase IN ('succeeded','failed','unknown') THEN dispatched
					ELSE false
				END)
			)`;
		await sql`CREATE UNIQUE INDEX IF NOT EXISTS approval_decisions ON approval_operations ((decision->>'requestId'))`;
		await sql`CREATE UNIQUE INDEX IF NOT EXISTS approval_invocations ON approval_operations ((decision->>'invocationId'))`;
		await sql`CREATE UNIQUE INDEX IF NOT EXISTS approval_stops ON approval_operations ((stop->>'requestId'))`;
		await sql`CREATE INDEX IF NOT EXISTS approval_pending ON approval_operations (source,source_version,scope_id,expires_at) WHERE phase='open'`;
	},
};
