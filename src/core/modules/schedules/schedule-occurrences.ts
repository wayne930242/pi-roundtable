import type { SQL, TransactionSQL } from "bun";
import type { Migration } from "../../db/migrations.ts";
import type { Schedule } from "./schedule-store.ts";

/** A definition may be edited away and back, including through a different host. Advancing a
 * recurring job and reporting status are not edits. Don't put this evidence in public schedules. */
export const occurrenceMigration: Migration = {
	name: "schedule-occurrences-v1",
	async up(sql) {
		await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS definition_id uuid NOT NULL DEFAULT gen_random_uuid()`;
		await sql`CREATE OR REPLACE FUNCTION schedule_definition_changed() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN
				IF (to_jsonb(OLD) - ARRAY['next_run','last_run','last_status']) IS DISTINCT FROM
				   (to_jsonb(NEW) - ARRAY['next_run','last_run','last_status'])
				   OR (NEW.next_run IS DISTINCT FROM OLD.next_run AND NEW.last_run IS NOT DISTINCT FROM OLD.last_run) THEN
					NEW.definition_id := gen_random_uuid();
				END IF;
				RETURN NEW;
			END $$`;
		await sql`CREATE OR REPLACE TRIGGER schedule_definition BEFORE UPDATE ON schedules
			FOR EACH ROW EXECUTE FUNCTION schedule_definition_changed()`;
		// No FK to a live schedule: consuming a one-shot deletes it. Do not retain scripts,
		// prompts, precheck output or tool arguments in a second database history.
		await sql`CREATE TABLE IF NOT EXISTS schedule_occurrences (
			id uuid PRIMARY KEY, schedule_id bigint NOT NULL, definition_id uuid NOT NULL,
			due timestamptz NOT NULL, fired timestamptz NOT NULL, consumed boolean NOT NULL,
			snapshot text NOT NULL, origin text NOT NULL, finding text NOT NULL
		)`;
	},
};

/** Pausing affects future claims only. Keep the definition witnessed by already claimed runs. */
export const pauseMigration: Migration = {
	name: "schedules-paused",
	async up(sql) {
		await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false`;
		await sql`CREATE OR REPLACE FUNCTION schedule_definition_changed() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
 IF (to_jsonb(OLD) - ARRAY['next_run','last_run','last_status','paused']) IS DISTINCT FROM
 (to_jsonb(NEW) - ARRAY['next_run','last_run','last_status','paused'])
 OR (NEW.next_run IS DISTINCT FROM OLD.next_run AND NEW.last_run IS NOT DISTINCT FROM OLD.last_run
 AND NOT (OLD.paused AND NOT NEW.paused)) THEN
 NEW.definition_id := gen_random_uuid();
 END IF;
 RETURN NEW;
 END $$`;
	},
};

/**
 * What a pause was made for. It is no part of the definition, and goes with the pause also where a
 * host from before this column ends it.
 */
export const pausedForMigration: Migration = {
	name: "schedules-paused-for",
	async up(sql) {
		await sql`ALTER TABLE schedules ADD COLUMN IF NOT EXISTS paused_for text`;
		await sql`CREATE OR REPLACE FUNCTION schedule_definition_changed() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
 IF NOT NEW.paused THEN NEW.paused_for := NULL; END IF;
 IF (to_jsonb(OLD) - ARRAY['next_run','last_run','last_status','paused','paused_for']) IS DISTINCT FROM
 (to_jsonb(NEW) - ARRAY['next_run','last_run','last_status','paused','paused_for'])
 OR (NEW.next_run IS DISTINCT FROM OLD.next_run AND NEW.last_run IS NOT DISTINCT FROM OLD.last_run
 AND NOT (OLD.paused AND NOT NEW.paused)) THEN
 NEW.definition_id := gen_random_uuid();
 END IF;
 RETURN NEW;
 END $$`;
	},
};

const versions = new WeakMap<Schedule, string>();
export function versioned(schedule: Schedule, version: string) {
	versions.set(schedule, version);
	return schedule;
}
export const revisionOf = (schedule: Schedule) => versions.get(schedule);

/** The lock guards the transaction. A revocation by this store must also fence callbacks
 * already handed to the runtime, including the last asynchronous policy check after commit. */
export class ScheduleVersions {
	readonly #active = new Map<number, AbortController>();
	changed(id: number) {
		this.#active.get(id)?.abort();
		this.#active.delete(id);
	}
	async witness(tx: TransactionSQL | SQL, id: number, version: string) {
		const [row] =
			await tx`SELECT definition_id FROM schedules WHERE id=${id} AND definition_id=${version} FOR SHARE`;
		if (!row) return;
		let controller = this.#active.get(id);
		if (!controller) {
			controller = new AbortController();
			this.#active.set(id, controller);
		}
		const signal = controller.signal;
		return { current: () => !signal.aborted };
	}
}
