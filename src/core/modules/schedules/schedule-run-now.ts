import type { SQL, TransactionSQL } from "bun";
import type { BackgroundRunsAs } from "../../contract/channels.ts";
import type { Migration } from "../../db/migrations.ts";
import { ScheduleError } from "../../domain/errors.ts";
import { isTaskChannel } from "../../domain/task-channel.ts";
import type { Logger } from "../../kernel/log.ts";
import type { ScheduleStore } from "../../plugin-api/services.ts";
import type { Schedule } from "./schedule-store.ts";

/**
 * Why a schedule is not run now.
 * - `gone`: there is none of that id; an archived agent's schedules are cancelled with it.
 * - `once`: it runs one time, at its own time.
 * - `paused`: it runs again once it is resumed.
 * - `closed`: its task conversation takes no run, such as one of an archived or completed task.
 * - `running`: a run of it is going, whether due or asked for.
 * - `asked`: another request for it waits for the scheduler.
 * - `reused`: the request id already stands for another schedule or another person.
 */
export type ScheduleRunRefusal =
	| "gone"
	| "once"
	| "paused"
	| "closed"
	| "running"
	| "asked"
	| "reused";

export type ScheduleRunAnswer =
	| { ok: true }
	| { ok: false; refused: ScheduleRunRefusal };

/** What became of a request. */
export interface ScheduleRunRequest {
	schedule: number;
	/** Who asked. */
	by: string;
	askedAt: Date;
	/** `waiting` for a tick, `running`, `ended`, `refused` at once, or `dropped` before it started. */
	state: "waiting" | "running" | "ended" | "refused" | "dropped";
	/**
	 * Refused: the code. Dropped: the code of what came between, or `late` when no tick could start it
	 * within ten minutes. Ended: the run's status, as the schedule's own `lastStatus`, or `lost` when
	 * the host went away during the run, which is not sent again.
	 */
	why?: string;
}

/** Runs a recurring schedule once, now, without moving its next run. */
export interface ScheduleRuns {
	/**
	 * Asks for one run. The scheduler takes it at its next check, within half a minute, and runs it as
	 * a due one: as the schedule's creator, after its precheck, with its status. `requestId` is the
	 * caller's own, such as a UUID made at the press: asked again with it, for the same schedule and
	 * person, the answer is the first one, and nothing runs twice.
	 *
	 * It does not check whether `by`, the asking person's principal, may do this: the caller does,
	 * and lets only those ask who may change the schedule. The run has its creator's rights, not theirs.
	 */
	request(
		schedule: number,
		ask: { requestId: string; by: string },
	): Promise<ScheduleRunAnswer>;
	/** What became of a request; undefined for an id nobody asked with. Whom to tell is the caller's to check. */
	find(requestId: string): Promise<ScheduleRunRequest | undefined>;
}

/**
 * Every request, kept so that its id always has its first answer; and, only while it goes, each
 * ordinary run (`by_id` is null), so that no run asked for starts beside it.
 */
export const scheduleRunsMigration: Migration = {
	name: "schedule-runs",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS schedule_runs (
			request_id text PRIMARY KEY,
			schedule_id bigint NOT NULL,
			by_id text,
			state text NOT NULL,
			why text,
			asked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			seen_at timestamptz NOT NULL DEFAULT clock_timestamp()
		)`;
		await sql`CREATE INDEX IF NOT EXISTS schedule_runs_open ON schedule_runs (schedule_id)
			WHERE state IN ('waiting', 'running')`;
	},
};

/** A run the scheduler may start. */
export interface StartedRun {
	/** Its status once it ended; undefined when it was not claimed, which puts a request back. Never rejects. */
	end(status: string | undefined): Promise<void>;
}

interface Row {
	schedule_id: string | number;
	by_id: string;
	state: ScheduleRunRequest["state"];
	why: string | null;
	asked_at: Date;
}

const REQUEST_ID = /^[\w.-]{1,128}$/;
/** How often a host says that its runs go on. One it was silent about for two minutes is lost. */
const BEAT_MS = 20_000;

const stale = (sql: SQL) =>
	sql`seen_at <= clock_timestamp() - interval '2 minutes'`;
const late = (sql: SQL) =>
	sql`asked_at <= clock_timestamp() - interval '10 minutes'`;

/** Why the schedule itself takes no run asked for. */
function standing(schedule: Schedule | undefined) {
	if (!schedule) return "gone";
	if (schedule.recurrence.kind === "once") return "once";
	return schedule.paused ? "paused" : undefined;
}

export interface ScheduleRunsOptions {
	sql: SQL;
	store: Pick<ScheduleStore, "get">;
	/** Who a run would run as, asked for a task conversation, whose claim knows when it is closed. */
	runsAs?: (schedule: Schedule) => Promise<BackgroundRunsAs>;
	logger: Logger;
}

/** The requests in the database, and the scheduler's side of them. */
export class PgScheduleRuns implements ScheduleRuns {
	readonly #options: ScheduleRunsOptions;
	/** This process's runs, by the key of their row. */
	readonly #going = new Map<string, { schedule: number; asked: boolean }>();
	#beat: ReturnType<typeof setInterval> | undefined;

	constructor(options: ScheduleRunsOptions) {
		this.#options = options;
	}

	async request(
		schedule: number,
		{ requestId, by }: { requestId: string; by: string },
	): Promise<ScheduleRunAnswer> {
		if (!REQUEST_ID.test(requestId) || !by || !Number.isSafeInteger(schedule))
			throw new ScheduleError(
				"a run is asked for with a schedule's number, a request id of 1 to 128 letters, digits, dots, dashes and underscores, and who asks",
			);
		const { sql } = this.#options;
		const first = await this.#first(sql, schedule, requestId, by);
		if (first) return first;
		const refusal = await this.#refusal(schedule);
		return this.#alone(schedule, async (tx) => {
			const refused = refusal ?? (await this.#busy(tx, schedule));
			const [made] = await tx`INSERT INTO schedule_runs
				(request_id, schedule_id, by_id, state, why)
				VALUES (${requestId}, ${schedule}, ${by}, ${refused ? "refused" : "waiting"}, ${refused ?? null})
				ON CONFLICT (request_id) DO NOTHING RETURNING 1 AS made`;
			if (made) return refused ? { ok: false, refused } : { ok: true };
			// The same request came twice at once, or its id did for another schedule.
			return (
				(await this.#first(tx, schedule, requestId, by)) ?? {
					ok: false,
					refused: "reused",
				}
			);
		});
	}

	async find(requestId: string): Promise<ScheduleRunRequest | undefined> {
		const row = await this.#row(this.#options.sql, requestId);
		return (
			row && {
				schedule: Number(row.schedule_id),
				by: row.by_id,
				askedAt: row.asked_at,
				state: row.state,
				...(row.why !== null && { why: row.why }),
			}
		);
	}

	/**
	 * For the scheduler: says that a due run starts. Undefined while a run someone asked for goes, so
	 * the due one waits for its end. What cannot be written down stops no due run.
	 */
	async begin(schedule: number): Promise<StartedRun | undefined> {
		if (this.#has(schedule, true)) return undefined;
		const key = crypto.randomUUID();
		try {
			const free = await this.#alone(schedule, async (tx) => {
				const [asked] = await tx`SELECT 1 FROM schedule_runs
					WHERE schedule_id = ${schedule} AND state = 'running' AND by_id IS NOT NULL
					AND NOT (${stale(tx)}) LIMIT 1`;
				if (asked) return false;
				await tx`INSERT INTO schedule_runs (request_id, schedule_id, state)
					VALUES (${key}, ${schedule}, 'running')`;
				return true;
			});
			return free ? this.#started(key, schedule, false) : undefined;
		} catch (err) {
			this.#options.logger.error({ schedule, err }, "due run not noted");
			return { end: async () => {} };
		}
	}

	/** For the scheduler: the requests that wait, oldest first. Closes those that waited too long and the runs whose host is gone. */
	async waiting(): Promise<{ requestId: string; schedule: number }[]> {
		const { sql } = this.#options;
		const open: (Row & { request_id: string; over: boolean })[] =
			await sql`SELECT request_id, schedule_id, by_id, state,
				CASE state WHEN 'waiting' THEN ${late(sql)} ELSE ${stale(sql)} END AS over
			FROM schedule_runs WHERE state IN ('waiting', 'running') ORDER BY asked_at, request_id`;
		for (const { request_id: key, by_id, state, over } of open) {
			if (!over || this.#going.has(key)) continue;
			if (state === "waiting") await this.#drop(key, "late");
			else if (by_id === null)
				await sql`DELETE FROM schedule_runs WHERE request_id = ${key} AND ${stale(sql)}`;
			else
				await sql`UPDATE schedule_runs SET state = 'ended', why = 'lost'
					WHERE request_id = ${key} AND state = 'running' AND ${stale(sql)}`;
		}
		return open
			.filter(({ state, over }) => state === "waiting" && !over)
			.map((row) => ({
				requestId: row.request_id,
				schedule: Number(row.schedule_id),
			}));
	}

	/**
	 * For the scheduler: takes a waiting request, for this host alone, with the schedule as it is now.
	 * Undefined when it has to wait for a run that goes, another host has it, or it may no longer run.
	 */
	async take(
		requestId: string,
		id: number,
	): Promise<{ schedule: Schedule; run: StartedRun } | undefined> {
		const schedule = await this.#options.store.get(id);
		const why = standing(schedule);
		if (!schedule || why) {
			await this.#drop(requestId, why ?? "gone");
			return undefined;
		}
		const taken = await this.#alone(id, async (tx) => {
			if ((await this.#busy(tx, id)) === "running") return false;
			const [mine] = await tx`UPDATE schedule_runs
				SET state = 'running', seen_at = clock_timestamp()
				WHERE request_id = ${requestId} AND state = 'waiting' AND NOT (${late(tx)})
				RETURNING 1 AS mine`;
			return !!mine;
		});
		return taken
			? { schedule, run: this.#started(requestId, id, true) }
			: undefined;
	}

	/** Runs `work` while no other host decides on a run of this schedule. */
	#alone<T>(schedule: number, work: (tx: TransactionSQL) => Promise<T>) {
		return this.#options.sql.begin(async (tx) => {
			await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`schedules/run:${schedule}`}, 0))`;
			return work(tx);
		});
	}

	#has(schedule: number, asked = false): boolean {
		return [...this.#going.values()].some(
			(run) => run.schedule === schedule && (run.asked || !asked),
		);
	}

	async #busy(
		tx: TransactionSQL,
		schedule: number,
	): Promise<"running" | "asked" | undefined> {
		if (this.#has(schedule)) return "running";
		const open: Pick<Row, "state">[] = await tx`SELECT state FROM schedule_runs
			WHERE schedule_id = ${schedule} AND ((state = 'running' AND NOT (${stale(tx)}))
				OR (state = 'waiting' AND NOT (${late(tx)})))`;
		if (open.some(({ state }) => state === "running")) return "running";
		return open.length ? "asked" : undefined;
	}

	async #refusal(id: number): Promise<ScheduleRunRefusal | undefined> {
		const schedule = await this.#options.store.get(id);
		const why = standing(schedule);
		if (!schedule || why) return why;
		// Only a task's claim is asked before the run: a room's may know a run by its approvals alone,
		// which it gets when it starts. An identity service that cannot tell leaves it to the run too.
		if (!isTaskChannel(schedule.channel)) return undefined;
		const runs = await this.#options.runsAs?.(schedule).catch(() => undefined);
		return runs && "skipped" in runs ? "closed" : undefined;
	}

	async #row(sql: SQL, requestId: string): Promise<Row | undefined> {
		const [row]: Row[] = await sql`SELECT * FROM schedule_runs
			WHERE request_id = ${requestId} AND by_id IS NOT NULL`;
		return row;
	}

	/** The answer the id already has. */
	async #first(
		sql: SQL,
		schedule: number,
		requestId: string,
		by: string,
	): Promise<ScheduleRunAnswer | undefined> {
		const row = await this.#row(sql, requestId);
		if (!row) return undefined;
		if (Number(row.schedule_id) !== schedule || row.by_id !== by)
			return { ok: false, refused: "reused" };
		return row.state === "refused"
			? { ok: false, refused: row.why as ScheduleRunRefusal }
			: { ok: true };
	}

	async #drop(requestId: string, why: string): Promise<void> {
		await this.#options
			.sql`UPDATE schedule_runs SET state = 'dropped', why = ${why}
			WHERE request_id = ${requestId} AND state = 'waiting'`;
	}

	#started(key: string, schedule: number, asked: boolean): StartedRun {
		const { sql, logger } = this.#options;
		this.#going.set(key, { schedule, asked });
		this.#beat ??= setInterval(() => void this.#seen(), BEAT_MS);
		this.#beat.unref();
		return {
			end: async (status) => {
				try {
					if (!asked)
						await sql`DELETE FROM schedule_runs WHERE request_id = ${key}`;
					else if (status === undefined)
						await sql`UPDATE schedule_runs SET state = 'waiting' WHERE request_id = ${key}`;
					else
						await sql`UPDATE schedule_runs SET state = 'ended', why = ${status} WHERE request_id = ${key}`;
				} catch (err) {
					// Nobody says any more that it goes on, so it ends as lost.
					logger.error({ schedule, err }, "end of a run not noted");
				} finally {
					this.#going.delete(key);
					if (!this.#going.size) {
						clearInterval(this.#beat);
						this.#beat = undefined;
					}
				}
			},
		};
	}

	async #seen(): Promise<void> {
		const { sql, logger } = this.#options;
		try {
			await sql`UPDATE schedule_runs SET seen_at = clock_timestamp()
				WHERE state = 'running' AND request_id IN ${sql([...this.#going.keys()])}`;
		} catch (err) {
			logger.warn({ err }, "running schedules not noted");
		}
	}
}
