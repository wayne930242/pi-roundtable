import type { SQL, TransactionSQL } from "bun";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { errorKind } from "../pocket/error-kind.ts";
import type { Scope } from "../pocket/store.ts";
import type { SourceCopy } from "./api-types.ts";
import { dayOf, daysBefore, whenOf } from "./clock.ts";
import { LIMITS } from "./limits.ts";
import {
	type ChosenRange,
	coverage,
	missingDays,
	nextGap,
	OPEN_DAYS,
	type Retry,
	type Skipped,
	shownDays,
	waiting,
} from "./source-days.ts";
import { type SourceClock, SourceFills, systemClock } from "./source-fills.ts";
import { finishRead, keepDays } from "./source-store.ts";
import type { Id, Query, SpaceSource } from "./types.ts";

/** How long a source has for its answer, and how long nobody else asks it meanwhile. */
const READ_MS = 20_000;
const LEASE_S = 30;
/** A source that goes on after its time is asked again when it is done, or after so long at most. */
const HOLD_MS = 120_000;
/** An older copy is fetched again when its Space is opened, but not right after a try that failed. */
const STALE_MS = 3_600_000;
const AGAIN_S = 300;
interface Fill {
	days: number;
	after: string;
}

/** One number of a source that can be kept. */
export interface DayNumber {
	series: Id;
	day: string;
	value: number;
}
/** The one who asks a source now, and for what. */
export interface Lease extends Scope {
	id: string;
	source: SpaceSource;
	from: string;
	to: string;
	started: number;
	today: string;
	batch: boolean;
	confirmed: boolean;
}
interface CopyRow {
	source: string;
	lease: string | null;
	skipped: Skipped | null;
	batch: boolean;
	at: Date | null;
	busy: boolean;
	failed: boolean;
}

/**
 * The host's own copies of the numbers it reads elsewhere, by day. A source is asked for its owner
 * alone, with days and the ids of its own series: nothing of a page or a definition goes there. A
 * page reads the copy, and never waits for the source.
 */
export class SpaceSources {
	readonly #stopped = new AbortController();
	readonly #fills: SourceFills;
	readonly #reads = new Set<Promise<void>>();
	/** A timer follows this generation of the copy, never a later read by another process. */
	readonly #generation = new WeakMap<SourceCopy, string>();
	/** The last call of each source that has not ended, and until when the next one waits for it. */
	readonly #going = new Map<Id, { ended: Promise<void>; until: number }>();
	constructor(
		private readonly host: Pick<
			OwnerAppOptions,
			"database" | "logger" | "timeZone"
		>,
		private readonly sources: Readonly<Record<Id, SpaceSource>>,
		/** An answer came, or none. */
		private readonly told: (whose: Scope, source: Id) => void,
		private readonly readMs = READ_MS,
		private readonly holdMs = HOLD_MS,
		private readonly clock: SourceClock = systemClock,
	) {
		this.#fills = new SourceFills(
			host,
			clock,
			async (whose, id, days, after) => {
				const lease = await host.database.begin((tx) =>
					this.lease(
						tx,
						whose,
						id,
						after === "open" ? "when it is old" : { days, after },
					),
				);
				if (!lease || lease === "busy") return lease;
				this.fetch(lease);
				return "taken";
			},
		);
	}

	/** How old the copy of each is. */
	async copies(
		sql: SQL | TransactionSQL,
		{ team, owner }: Scope,
		named: Iterable<Id>,
		queries: Query[] = [],
	): Promise<Record<Id, SourceCopy>> {
		const ids = [...named];
		if (!ids.length) return {};
		const rows: CopyRow[] =
			await sql`SELECT named.source, known.lease::text, known.batch AND known.until > clock_timestamp() AS batch, known.skipped,
				coalesce(known.answered_at, (SELECT max(at) FROM web_space_series
					WHERE team_id = ${team} AND owner_id = ${owner} AND source = named.source)) AS at,
				coalesce(known.until > clock_timestamp() AND (NOT known.batch OR known.refresh), false) AS busy,
				coalesce(known.asked_at > coalesce(known.answered_at, '-infinity'), false) AS failed
			FROM unnest(${sql.array(ids, "TEXT")}) AS named (source)
			LEFT JOIN web_space_sources AS known ON known.team_id = ${team}
				AND known.owner_id = ${owner} AND known.source = named.source`;
		const zone = this.#zone;
		const result: Record<Id, SourceCopy> = {};
		const today = this.#today;
		const now = this.clock.now();
		for (const {
			source: id,
			lease,
			skipped,
			at,
			batch,
			busy,
			failed,
		} of rows) {
			const source = this.sources[id];
			const copy: SourceCopy = {
				name: source?.name ?? id,
				at: at?.toISOString() ?? null,
				when: at ? whenOf(at.toISOString(), zone) : "",
			};
			result[id] = copy;
			if (busy) copy.busy = true;
			else if (failed) copy.failed = true;
			if (lease && !batch) this.#generation.set(copy, lease);
			if (source)
				Object.assign(
					copy,
					await coverage(sql, { team, owner }, source, shownDays(queries, id), {
						today,
						zone,
						now,
						skipped: skipped ?? {},
					}),
				);
		}
		return result;
	}

	/**
	 * Fetches the old ones among these copies, without anyone waiting for it, and gives the copies as
	 * they stand then: those now asked for are `busy`.
	 */
	async refreshOld(
		whose: Scope,
		copies: Record<Id, SourceCopy>,
		chosen?: ChosenRange,
	): Promise<Record<Id, SourceCopy>> {
		const now = { ...copies };
		for (const [id, original] of Object.entries(copies)) {
			const { failed, ...copy } = original;
			const source = this.sources[id];
			if (!source || this.#stopped.signal.aborted) continue;
			if (source.days && chosen && copy.filling)
				this.#fills.choose(whose, id, chosen);
			if (copy.busy) continue;
			if (
				copy.at !== null &&
				this.clock.now() - Date.parse(copy.at) <= STALE_MS &&
				!(source.days && failed)
			) {
				const generation = this.#generation.get(original);
				if (source.days && generation) this.#fills.pause(whose, id, generation);
				continue;
			}
			const lease = await this.host.database.begin((tx) =>
				this.lease(tx, whose, id, "when it is old"),
			);
			if (lease === "busy") this.#fills.pause(whose, id, "open");
			if (!lease || lease === "busy") continue;
			this.fetch(lease);
			now[id] = { ...copy, busy: true };
		}
		return now;
	}

	/**
	 * Takes the right to ask a source, which nobody else has until this one is done. Undefined when
	 * it is asked for this owner already, or need not be; `busy` when it is asked for another one. It
	 * lasts for the call and for the wait before it, where this process has one that has not ended.
	 */
	async lease(
		tx: TransactionSQL,
		{ team, owner }: Scope,
		id: Id,
		when: "now" | "when it is old" | Fill,
	): Promise<Lease | "busy" | undefined> {
		const source = this.sources[id];
		if (!source || this.#stopped.signal.aborted) return undefined;
		await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`web/space-source:${team}:${id}`}, 0))`;
		const others = await tx`SELECT 1 FROM web_space_sources
			WHERE team_id = ${team} AND source = ${id} AND owner_id <> ${owner}
			AND until > clock_timestamp()`;
		if (others.length) return "busy";
		const today = this.#today;
		const started = this.clock.now();
		let confirmed = false;
		let gap: { from: string; to: string } | undefined;
		if (typeof when === "object") {
			if (!source.days) return undefined;
			// A second process may have refreshed, failed or already taken the next batch.
			const [last]: {
				retry: Retry | null;
				skipped: Skipped;
				confirmed: boolean;
			}[] = await tx`SELECT retry, skipped,
				EXISTS (SELECT 1 FROM web_space_source_asks WHERE team_id = ${team} AND owner_id = ${owner}
					AND source = ${id} AND last_day = ${today}::text::date) AS confirmed
				FROM web_space_sources WHERE team_id = ${team} AND owner_id = ${owner} AND source = ${id}
				AND lease = ${when.after} AND answered_at >= asked_at AND (until IS NULL OR until <= clock_timestamp())`;
			if (!last) return undefined;
			confirmed = last.confirmed;
			const missing = await missingDays(
				tx,
				{ team, owner },
				source,
				today,
				when.days,
				this.#zone,
				started,
			);
			// Weekly retries must not keep untouched history out of reach.
			const unskipped = missing.filter(
				(back) => last.skipped[daysBefore(today, back)] === undefined,
			);
			gap = nextGap(
				today,
				unskipped.length
					? unskipped
					: missing.filter(
							(back) =>
								!waiting(last.skipped, daysBefore(today, back), started),
						),
				source.days,
				last.retry,
			);
			if (!gap) return undefined;
		} else if (source.days) {
			const queued =
				await tx`UPDATE web_space_sources SET refresh = true WHERE team_id = ${team}
				AND owner_id = ${owner} AND source = ${id} AND batch AND until > clock_timestamp() RETURNING 1`;
			if (queued.length) return undefined;
		}
		const lease = crypto.randomUUID() as string;
		const seconds = LEASE_S + this.#wait(id) / 1000;
		const mine = await tx`INSERT INTO web_space_sources AS known
				(team_id, owner_id, source, lease, until, asked_at)
			VALUES (${team}, ${owner}, ${id}, ${lease},
				clock_timestamp() + make_interval(secs => ${seconds}), clock_timestamp())
			ON CONFLICT (team_id, owner_id, source) DO UPDATE
				SET lease = excluded.lease, until = excluded.until, batch = ${!!gap}, refresh = false,
					asked_at = CASE WHEN ${!!gap} THEN known.asked_at ELSE excluded.asked_at END
				WHERE coalesce(known.until <= clock_timestamp(), true) ${
					when !== "when it is old"
						? tx``
						: tx`AND known.asked_at <= clock_timestamp() - make_interval(secs => ${AGAIN_S})`
				}
			RETURNING 1`;
		if (!mine.length) return undefined;
		const held = {
			id: lease,
			team,
			owner,
			source,
			started,
			today,
			batch: !!gap,
			confirmed,
		};
		if (gap) return { ...held, ...gap };
		const oldest = source.days
			? undefined
			: (
					await missingDays(
						tx,
						held,
						source,
						today,
						LIMITS.days,
						this.#zone,
						started,
					)
				).at(-1);
		return {
			...held,
			from: daysBefore(today, oldest ?? OPEN_DAYS - 1),
			to: today,
		};
	}

	get #today(): string {
		return dayOf(new Date(this.clock.now()).toISOString(), this.#zone);
	}

	/** How long the next call of a source waits at most for the end of the last one. */
	#wait(source: Id): number {
		const { until = 0 } = this.#going.get(source) ?? {};
		return Math.max(0, until - this.clock.now());
	}

	/** Lets the last call of a source end first, one that heeds no signal as well. */
	async #turn(source: Id): Promise<void> {
		const going = this.#going.get(source);
		if (!going) return;
		const over = AbortSignal.any([
			this.#stopped.signal,
			AbortSignal.timeout(this.#wait(source)),
		]);
		await inTime(going.ended, over).catch(() => undefined);
	}

	/** Asks the source in the background, keeps what it answers and tells that it is over. */
	fetch(lease: Lease): void {
		if (lease.source.days) this.#fills.interrupt(lease, lease.source.id);
		const work = this.#fetch(lease).finally(() => {
			this.#reads.delete(work);
			this.told(lease, lease.source.id);
		});
		this.#reads.add(work);
	}

	async #fetch(lease: Lease): Promise<void> {
		const { source, owner, from, to } = lease;
		const place = { source: source.id };
		let answered = false;
		try {
			await this.#turn(source.id);
			const signal = AbortSignal.any([
				this.#stopped.signal,
				AbortSignal.timeout(this.readMs),
			]);
			signal.throwIfAborted();
			// One that is no promise, or throws at once, is a refusal like any other.
			const read = Promise.resolve().then(() =>
				source.read({
					ownerId: owner,
					series: Object.keys(source.series),
					from,
					to,
					signal,
				}),
			);
			this.#follow(source.id, read);
			const answer = await inTime(read, signal);
			const { numbers, dropped } = numbersOf(answer, lease);
			if (dropped)
				this.host.logger.warn(
					{ ...place, dropped },
					"a source answered with numbers that cannot be kept",
				);
			if (dropped && !numbers.length)
				throw new Error("nothing of the answer can be kept");
			answered = true;
			await this.#finish(lease, numbers);
		} catch (error) {
			this.host.logger.warn(
				{ ...errorKind(error), ...place },
				"a source gave no answer",
			);
			// A storage failure is not evidence that the source refused this day.
			await this.#finish(
				answered ? { ...lease, confirmed: false } : lease,
			).catch(() => {
				// An unreachable database releases the lease on expiry.
				this.#fills.end(lease, source.id);
			});
		}
	}

	#follow(source: Id, read: Promise<unknown>): void {
		const ended = read.then(
			() => undefined,
			() => undefined,
		);
		const going = { ended, until: this.clock.now() + this.holdMs };
		this.#going.set(source, going);
		void ended.then(() => {
			if (this.#going.get(source) === going) this.#going.delete(source);
		});
	}

	async #finish(lease: Lease, numbers?: DayNumber[]) {
		const { team, source } = lease;
		const result = await this.host.database.begin(async (tx) => {
			// Keep the lock order of lease(): finishing a batch may also start a queued refresh.
			if (lease.batch)
				await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`web/space-source:${team}:${source.id}`}, 0))`;
			const outcome = numbers
				? "success"
				: this.#stopped.signal.aborted
					? "stopped"
					: "refused";
			const done = await finishRead(tx, lease, outcome);
			if (!done) return;
			if (numbers) await keepDays(tx, lease, numbers, this.#zone);
			const queued = done.refresh
				? await this.lease(tx, lease, source.id, "now")
				: undefined;
			return { ...done, queued };
		});
		if (!result) return;
		if (result.queued && result.queued !== "busy") this.fetch(result.queued);
		else if (source.days && result.continue)
			this.#fills.pause(lease, source.id, lease.id);
		else this.#fills.end(lease, source.id);
	}

	get #zone(): string {
		return this.host.timeZone ?? "UTC";
	}

	async stop(): Promise<void> {
		this.#stopped.abort();
		await this.#fills.stop();
		// A finishing batch can hand off a queued refresh while we wait.
		while (this.#reads.size) await Promise.all(this.#reads);
	}
}

/** What comes of it, or a refusal once the time is over, whether it heeds the signal or not. */
function inTime<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const over = () => reject(new Error("the source took too long"));
		if (signal.aborted) over();
		signal.addEventListener("abort", over, { once: true });
		read
			.then(resolve, reject)
			.finally(() => signal.removeEventListener("abort", over));
	});
}

const DAY = /^\d{4}-\d\d-\d\d$/;
const isDay = (day: unknown): day is string =>
	typeof day === "string" &&
	DAY.test(day) &&
	!Number.isNaN(Date.parse(day)) &&
	daysBefore(day, 0) === day;

/**
 * What can be kept of an answer, whatever a source of the host's own gives: finite numbers, of the
 * series and the days it was asked for. The last one of a day stands.
 */
export function numbersOf(
	answer: unknown,
	{ source, from, to }: Pick<Lease, "source" | "from" | "to">,
): { numbers: DayNumber[]; dropped: number } {
	if (typeof answer !== "object" || answer === null || Array.isArray(answer))
		throw new Error("the answer is no list of series");
	const found = new Map<string, DayNumber>();
	let dropped = 0;
	for (const [series, rows] of Object.entries(answer)) {
		if (!Object.hasOwn(source.series, series) || !Array.isArray(rows)) {
			dropped += 1;
			continue;
		}
		for (const row of rows as unknown[]) {
			const { day, value } = (row ?? {}) as Record<string, unknown>;
			if (
				isDay(day) &&
				day >= from &&
				day <= to &&
				typeof value === "number" &&
				Number.isFinite(value)
			)
				found.set(`${series} ${day}`, { series, day, value });
			else dropped += 1;
		}
	}
	return { numbers: [...found.values()], dropped };
}
