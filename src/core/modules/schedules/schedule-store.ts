import { isDeepStrictEqual } from "node:util";
import type { SQL } from "bun";
import type { Migration } from "../../db/migrations.ts";
import type { ChannelKey } from "../../domain/conversation.ts";
import { ScheduleError } from "../../domain/errors.ts";
import type { Tier } from "../../identity/speakers.ts";
import type { ScheduleStore } from "../../plugin-api/services.ts";
import type { PrecheckTool } from "./precheck-tools.ts";
import { nextRun, type Recurrence } from "./recurrence.ts";
import { SCHEDULE_MIGRATIONS, scheduleTables } from "./schedule-migrations.ts";
import {
	revisionOf,
	ScheduleVersions,
	versioned,
} from "./schedule-occurrences.ts";
import type { SchedulePlan } from "./schedule-tools.ts";

export interface Schedule {
	/** Whether the prompt came from a handed-off room turn. */
	helperHandoff?: true;
	/** While paused, nextRun is the stored time, not a pending firing. */
	paused?: boolean;
	/** What the pause was made for, as whoever made it named that; absent for one made by hand. */
	pausedFor?: string;
	id: number;
	channel: ChannelKey;
	/** The name of the background target whose conversation runs it; stored in the `mode` column. */
	target: string;
	title: string;
	prompt: string;
	recurrence: Recurrence;
	nextRun: Date;
	createdById: string;
	createdByName: string;
	/** The creator's tier when it was set; the schedule runs at it and lower tiers may not change it. */
	createdTier: Tier;
	createdAt: Date;
	/** The name of the precheck the host runs before its turn; absent, the turn always runs. */
	precheck?: string;
	/** The precheck script an agent wrote for it, run in the host's sandbox; a schedule has a name or a script, not both. */
	precheckScript?: string;
	/**
	 * The MCP tools its script may call, with those the owner approved as held when it was saved;
	 * absent for a script saved before tools were recorded, which must be saved again if it calls a held tool.
	 */
	precheckTools?: PrecheckTool[];
	/** How long, in minutes, each of its turns may work; absent, the runtime's default time limit. */
	timeLimitMinutes?: number;
	lastRun?: Date;
	lastStatus?: string;
}

export interface NewSchedule {
	helperHandoff?: true;
	channel: ChannelKey;
	target: string;
	title: string;
	prompt: string;
	recurrence: Recurrence;
	nextRun: Date;
	createdById: string;
	createdByName: string;
	createdTier: Tier;
	/** A registered precheck's name, run before each turn. */
	precheck?: string;
	/** A precheck script, run in the host's sandbox before each turn; not with `precheck`. */
	precheckScript?: string;
	/** The tools the script may call, as approved; required with `precheckScript`. */
	precheckTools?: PrecheckTool[];
	/** How long, in minutes, each of its turns may work. */
	timeLimitMinutes?: number;
}

/** The heading and the precheck's findings reach the next turn beside its prompt. */
export function changesTurnText(change: ScheduleChange) {
	return [
		change.title,
		change.prompt,
		change.precheck,
		change.precheckScript,
		change.precheckTools,
	].some((value) => value !== undefined);
}

export interface ScheduleChange {
	/** Any handed-off turn text sets this; only an owner's replacement prompt clears it. */
	helperHandoff?: true;
	paused?: boolean;
	/**
	 * With `paused: true`: what it is paused for, a name of the caller's own, kept with the pause this
	 * change makes and not with one that stands already. With `paused: false`: the change is made only
	 * where the pause was made for this. Any other pause or resume takes the name away.
	 */
	pausedFor?: string;
	title?: string;
	prompt?: string;
	recurrence?: Recurrence;
	nextRun?: Date;
	/** A registered precheck's name to run before each turn; null removes the schedule's precheck. */
	precheck?: string | null;
	/** A precheck script to run before each turn; null removes it. */
	precheckScript?: string | null;
	/** The tools a new script may call, as approved; required with a new `precheckScript`. */
	precheckTools?: PrecheckTool[];
	/** How long, in minutes, each turn may work; null returns it to the runtime's default. */
	timeLimitMinutes?: number | null;
}

interface Row {
	helper_handoff: boolean;
	paused: boolean;
	paused_for: string | null;
	definition_id: string;
	id: string | number;
	channel_key: ChannelKey;
	/** The target's name; the column keeps the name it had before targets existed. */
	mode: string;
	title: string;
	prompt: string;
	recurrence: string;
	next_run: Date;
	created_by_id: string;
	created_by_name: string;
	created_tier: Tier;
	created_at: Date;
	precheck: string | null;
	precheck_script: string | null;
	precheck_tools: string | null;
	time_limit_minutes: number | null;
	last_run: Date | null;
	last_status: string | null;
}

function recurrenceOf(row: Pick<Row, "recurrence">): Recurrence {
	// pi-lens-ignore: unchecked-throwing-call — this store wrote the JSON; a corrupt row should fail loudly
	return JSON.parse(row.recurrence) as Recurrence;
}

function toSchedule(row: Row): Schedule {
	return versioned(
		{
			id: Number(row.id),
			channel: row.channel_key,
			...(row.paused && { paused: true }),
			...(row.paused && row.paused_for && { pausedFor: row.paused_for }),
			target: row.mode,
			title: row.title,
			prompt: row.prompt,
			...(row.helper_handoff && { helperHandoff: true }),
			recurrence: recurrenceOf(row),
			nextRun: row.next_run,
			createdById: row.created_by_id,
			createdByName: row.created_by_name,
			createdTier: row.created_tier,
			createdAt: row.created_at,
			...(row.precheck ? { precheck: row.precheck } : {}),
			...(row.precheck_script ? { precheckScript: row.precheck_script } : {}),
			...(row.precheck_script && row.precheck_tools
				? // pi-lens-ignore: unchecked-throwing-call — this store wrote the JSON; a corrupt row should fail loudly
					{ precheckTools: JSON.parse(row.precheck_tools) as PrecheckTool[] }
				: {}),
			...(row.time_limit_minutes
				? { timeLimitMinutes: row.time_limit_minutes }
				: {}),
			...(row.last_run ? { lastRun: row.last_run } : {}),
			...(row.last_status ? { lastStatus: row.last_status } : {}),
		},
		row.definition_id,
	);
}

/** Refuses a schedule the table could not run: a precheck and a script both, or a script without its tools. */
function checked(schedule: NewSchedule | ScheduleChange): void {
	if (schedule.precheck && schedule.precheckScript)
		throw new ScheduleError(
			"a schedule has a precheck or a precheck script, not both",
		);
	if (schedule.precheckScript && !schedule.precheckTools)
		throw new ScheduleError(
			"a precheck script is saved with the tools it may call",
		);
}

async function insert(sql: SQL, schedule: NewSchedule): Promise<Schedule> {
	checked(schedule);
	const rows: Row[] = await sql`
		INSERT INTO schedules (channel_key, mode, title, prompt, recurrence, next_run,
			created_by_id, created_by_name, created_tier, precheck, precheck_script, precheck_tools,
			time_limit_minutes, helper_handoff)
		VALUES (${schedule.channel}, ${schedule.target}, ${schedule.title}, ${schedule.prompt},
			${JSON.stringify(schedule.recurrence)}, ${schedule.nextRun},
			${schedule.createdById}, ${schedule.createdByName}, ${schedule.createdTier},
			${schedule.precheck ?? null}, ${schedule.precheckScript ?? null},
			${schedule.precheckScript ? JSON.stringify(schedule.precheckTools) : null},
			${schedule.timeLimitMinutes ?? null}, ${!!schedule.helperHandoff})
		RETURNING *`;
	const [row] = rows;
	if (!row) throw new Error("the schedule insert returned no row");
	return toSchedule(row);
}

const pools = new WeakMap<PgScheduleStore, SQL>();
export function scheduleDatabase(store: PgScheduleStore): SQL {
	const sql = pools.get(store);
	if (!sql)
		throw new ScheduleError(
			"schedule approvals require the built-in schedule store",
		);
	return sql;
}

/** Scheduled turns, in the database. A one-time schedule's row is deleted once it fires. */
export class PgScheduleStore implements ScheduleStore {
	readonly #sql: SQL;
	readonly versions = new ScheduleVersions();

	private constructor(sql: SQL) {
		this.#sql = sql;
		pools.set(this, sql);
	}

	/** The store's tables; the host runs this before any store attaches. */
	static readonly migration = scheduleTables;
	static migrations(): Migration[] {
		return [...SCHEDULE_MIGRATIONS];
	}

	/** The store over the host's migrated pool. */
	static async attach(sql: SQL): Promise<PgScheduleStore> {
		return new PgScheduleStore(sql);
	}

	async create(schedule: NewSchedule): Promise<Schedule> {
		return insert(this.#sql, schedule);
	}

	/**
	 * Creates a schedule unless its creator already has `limit.max` of its target's schedules,
	 * counting those whose creator id is one of `limit.creators`; resolves the count reached instead.
	 * The count and the insert hold a lock on the creator, so creates at once by one person in many
	 * conversations stay within the limit.
	 */
	async createWithin(
		schedule: NewSchedule,
		limit: { creators: readonly string[]; max: number },
	): Promise<{ created: Schedule } | { reached: number }> {
		checked(schedule);
		return this.#sql.begin(async (tx) => {
			await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`schedules/creator:${schedule.createdById}`}, 0))`;
			const [row]: { count: string | number }[] = await tx`
				SELECT count(*) AS count FROM schedules
				WHERE mode = ${schedule.target} AND created_by_id IN ${tx([...limit.creators])}`;
			const count = Number(row?.count ?? 0);
			if (count >= limit.max) return { reached: count };
			return { created: await insert(tx, schedule) };
		});
	}

	async get(id: number): Promise<Schedule | undefined> {
		const rows: Row[] = await this
			.#sql`SELECT * FROM schedules WHERE id = ${id}`;
		return rows[0] ? toSchedule(rows[0]) : undefined;
	}

	async forChannel(channel: ChannelKey): Promise<Schedule[]> {
		const rows: Row[] = await this.#sql`
			SELECT * FROM schedules WHERE channel_key = ${channel} ORDER BY next_run`;
		return rows.map(toSchedule);
	}

	async all(): Promise<Schedule[]> {
		const rows: Row[] = await this
			.#sql`SELECT * FROM schedules ORDER BY next_run`;
		return rows.map(toSchedule);
	}

	async summaries() {
		const rows: (Pick<
			Row,
			"id" | "channel_key" | "title" | "recurrence" | "next_run" | "paused"
		> & {
			born: string;
		})[] = await this.#sql`
			SELECT id, channel_key, title, recurrence, next_run, paused,
				to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS born
			FROM schedules ORDER BY next_run`;
		return rows.map((row) => ({
			id: Number(row.id),
			channel: row.channel_key,
			title: row.title,
			recurrence: recurrenceOf(row),
			nextRun: row.next_run,
			createdAt: row.born,
			...(row.paused && { paused: true }),
		}));
	}

	/** Applies a change to one of the channel's schedules; undefined when it has no such schedule. */
	async update(
		channel: ChannelKey,
		id: number,
		change: ScheduleChange,
	): Promise<Schedule | undefined> {
		// Serialize with take before reading the clock or the advanced firing time.
		if (change.paused !== undefined)
			return this.#sql.begin(async (tx) => {
				const [row]: Row[] =
					await tx`SELECT * FROM schedules WHERE id=${id} AND channel_key=${channel} FOR UPDATE`;
				if (!row) return undefined;
				const current = toSchedule(row);
				// The row is held, so what kept it as it was is a pause made for something else.
				return (await this.#update(tx, current, change)) ?? current;
			});
		const current = await this.get(id);
		if (!current || current.channel !== channel) return undefined;
		const updated = await this.#update(this.#sql, current, change);
		if (updated) return updated;

		// A deletion may have committed while UPDATE waited. Check only for
		// existence in a fresh statement; never retry against the winning row.
		const [present] = await this.#sql`
			SELECT 1 FROM schedules WHERE id = ${id} AND channel_key = ${channel}
				AND created_by_id = ${current.createdById}`;
		if (!present) return undefined;
		throw new ScheduleError(
			`schedule #${id} changed; check schedule_list before trying again`,
		);
	}

	/** Never rebase an approved update onto a row read during the write. After every
	 * database wait re-inspect the exact call, including current grants and policy. */
	async conditional(
		plan: SchedulePlan,
		limits: { perChannel: number; perPrincipal?: number },
		verify: () => Promise<boolean>,
	) {
		const changed = () => new ScheduleError("the approved schedule changed");
		return this.#sql.begin(async (tx) => {
			if (plan.kind === "update") {
				const { schedule } = plan;
				const [row] =
					await tx`SELECT id FROM schedules WHERE id=${schedule.id} AND definition_id=${revisionOf(schedule)} AND paused=${!!schedule.paused} AND date_trunc('milliseconds',next_run)=${schedule.nextRun} FOR UPDATE`;
				if (!row || !(await verify())) throw changed();
				return this.#update(tx, schedule, plan.change);
			}
			const { schedule, creators } = plan;
			await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`schedules/channel:${schedule.channel}`}, 0))`;
			if (limits.perPrincipal !== undefined) {
				if (!creators?.length) throw changed();
				await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`schedules/creator:${schedule.createdById}`}, 0))`;
				const [row] =
					await tx`SELECT count(*) AS n FROM schedules WHERE mode=${schedule.target} AND created_by_id IN ${tx(creators)}`;
				if (Number(row.n) >= limits.perPrincipal) throw changed();
			}
			const [row] =
				await tx`SELECT count(*) AS n FROM schedules WHERE channel_key=${schedule.channel}`;
			if (Number(row.n) >= limits.perChannel || !(await verify()))
				throw changed();
			return insert(tx, schedule);
		});
	}

	async #update(sql: SQL, current: Schedule, change: ScheduleChange) {
		const { channel, id } = current;
		checked(change);
		// Setting one removes the other, so the scheduler never has to pick.
		const precheck = change.precheckScript
			? null
			: change.precheck === undefined
				? (current.precheck ?? null)
				: change.precheck;
		const precheckScript = change.precheck
			? null
			: change.precheckScript === undefined
				? (current.precheckScript ?? null)
				: change.precheckScript;
		// A new script brings its own tools; one kept keeps its tools; no script, no tools.
		const precheckTools = !precheckScript
			? null
			: change.precheckScript
				? JSON.stringify(change.precheckTools)
				: current.precheckTools
					? JSON.stringify(current.precheckTools)
					: null;
		const timeLimit =
			change.timeLimitMinutes === undefined
				? (current.timeLimitMinutes ?? null)
				: change.timeLimitMinutes;
		// Whether the name with the pause stays, which it is otherwise, and the only pause to be ended.
		const pausedFor = change.pausedFor ?? null;
		const keeps =
			change.paused === undefined ||
			(change.paused && !!current.paused && pausedFor !== null);
		const named = change.paused ? pausedFor : null;
		const only = change.paused === false ? pausedFor : null;
		let next = change.nextRun;
		if (current.paused && change.paused === false) {
			next = nextRun(change.recurrence ?? current.recurrence, new Date());
			if (!next)
				throw new ScheduleError(
					"That time has passed. Set a new time before resuming.",
				);
		}
		const rows: Row[] = await sql`
			UPDATE schedules SET
				paused = ${change.paused ?? !!current.paused},
				paused_for = CASE WHEN ${keeps}::boolean THEN paused_for ELSE ${named}::text END,
				title = ${change.title ?? current.title},
				prompt = ${change.prompt ?? current.prompt},
				helper_handoff = ${!!change.helperHandoff || (change.prompt === undefined && !!current.helperHandoff)},
				recurrence = ${JSON.stringify(change.recurrence ?? current.recurrence)},
				next_run = COALESCE(${next ?? null},next_run),
				precheck = ${precheck},
				precheck_script = ${precheckScript},
				precheck_tools = ${precheckTools},
				time_limit_minutes = ${timeLimit}
			WHERE id = ${id} AND channel_key = ${channel} AND definition_id = ${revisionOf(current)} AND paused = ${!!current.paused} AND date_trunc('milliseconds',next_run) = ${current.nextRun}
				AND (${only}::text IS NULL OR NOT paused OR paused_for = ${only})
			RETURNING *`;
		if (rows[0] && rows[0].definition_id !== revisionOf(current))
			this.versions.changed(id);
		return rows[0] ? toSchedule(rows[0]) : undefined;
	}

	/** Deletes a schedule, only from the given channel when one is given. */
	async remove(
		id: number,
		channel?: ChannelKey,
	): Promise<Schedule | undefined> {
		const rows: Row[] = channel
			? await this.#sql`
				DELETE FROM schedules WHERE id = ${id} AND channel_key = ${channel} RETURNING *`
			: await this.#sql`DELETE FROM schedules WHERE id = ${id} RETURNING *`;
		if (rows[0]) this.versions.changed(id);
		return rows[0] ? toSchedule(rows[0]) : undefined;
	}

	async due(now: Date): Promise<Schedule[]> {
		const rows: Row[] = await this.#sql`
			SELECT * FROM schedules WHERE NOT paused AND next_run <= ${now} ORDER BY next_run`;
		return rows.map(toSchedule);
	}

	/**
	 * Takes a due schedule before it runs: moves it to its next run, or deletes it when there
	 * is none. The next_run guard makes a second claim of the same run a no-op.
	 */
	async claim(
		schedule: Schedule,
		next: Date | undefined,
		now: Date,
	): Promise<boolean> {
		return !!(await this.take(schedule, next, now));
	}

	/** Return the locked pre-advance row, never the possibly stale result of due(). */
	async take(
		schedule: Schedule,
		next: Date | undefined,
		now: Date,
	): Promise<Schedule | undefined> {
		return this.#sql.begin(async (tx) => {
			const [row]: Row[] =
				await tx`SELECT * FROM schedules WHERE id=${schedule.id} FOR UPDATE`;
			if (
				!row ||
				row.paused ||
				(revisionOf(schedule) && revisionOf(schedule) !== row.definition_id)
			)
				return;
			const actual = toSchedule(row);
			const definition = ({ lastRun, lastStatus, ...rest }: Schedule) => rest;
			if (!isDeepStrictEqual(definition(actual), definition(schedule))) return;
			if (next)
				await tx`UPDATE schedules SET next_run = ${next}, last_run = ${now}, last_status = 'running' WHERE id=${schedule.id}`;
			else await tx`DELETE FROM schedules WHERE id=${schedule.id}`;
			return actual;
		});
	}

	/** Records how a run ended; a deleted one-time schedule has no row left to update. */
	async recordStatus(id: number, status: string): Promise<void> {
		await this
			.#sql`UPDATE schedules SET last_status = ${status} WHERE id = ${id}`;
	}
}
