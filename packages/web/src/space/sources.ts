import type { SQL, TransactionSQL } from "bun";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { errorKind } from "../pocket/error-kind.ts";
import type { Scope } from "../pocket/store.ts";
import type { SourceCopy } from "./api-types.ts";
import { dayOf, daysBefore, whenOf } from "./clock.ts";
import { LIMITS } from "./limits.ts";
import type { Id, SpaceSource } from "./types.ts";

/** How long a source has for its answer, and how long nobody else asks it meanwhile. */
const READ_MS = 20_000;
const LEASE_S = 30;
/** An older copy is fetched again when its Space is opened, but not right after a try that failed. */
const STALE_MS = 3_600_000;
const AGAIN_S = 300;
/** The newest days of a copy may still have been going on when it was made. */
const OPEN_DAYS = 2;

/** One number of a source that can be kept. */
interface DayNumber {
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
}
interface CopyRow {
	source: string;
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
	constructor(
		private readonly host: Pick<
			OwnerAppOptions,
			"database" | "logger" | "timeZone"
		>,
		private readonly sources: Readonly<Record<Id, SpaceSource>>,
		/** An answer came, or none. */
		private readonly told: (whose: Scope, source: Id) => void,
		private readonly readMs = READ_MS,
	) {}

	/** How old the copy of each is. */
	async copies(
		sql: SQL | TransactionSQL,
		{ team, owner }: Scope,
		named: Iterable<Id>,
	): Promise<Record<Id, SourceCopy>> {
		const ids = [...named];
		if (!ids.length) return {};
		const rows: CopyRow[] = await sql`SELECT named.source,
				greatest(known.answered_at, (SELECT max(at) FROM web_space_series
					WHERE team_id = ${team} AND owner_id = ${owner} AND source = named.source)) AS at,
				coalesce(known.until > clock_timestamp(), false) AS busy,
				coalesce(known.asked_at > coalesce(known.answered_at, '-infinity'), false) AS failed
			FROM unnest(${sql.array(ids, "TEXT")}) AS named (source)
			LEFT JOIN web_space_sources AS known ON known.team_id = ${team}
				AND known.owner_id = ${owner} AND known.source = named.source`;
		const zone = this.#zone;
		return Object.fromEntries(
			ids.map((id) => {
				const { at, busy, failed } =
					rows.find((row) => row.source === id) ?? {};
				const iso = at?.toISOString() ?? null;
				return [
					id,
					{
						name: this.sources[id]?.name ?? id,
						at: iso,
						when: iso === null ? "" : whenOf(iso, zone),
						...(busy
							? { busy: true as const }
							: failed && { failed: true as const }),
					},
				];
			}),
		);
	}

	/**
	 * Fetches the old ones among these copies, without anyone waiting for it, and gives the copies as
	 * they stand then: those now asked for are `busy`.
	 */
	async refreshOld(
		whose: Scope,
		copies: Record<Id, SourceCopy>,
	): Promise<Record<Id, SourceCopy>> {
		const now = { ...copies };
		for (const [id, { failed: _, ...copy }] of Object.entries(copies)) {
			const old =
				copy.at === null || Date.now() - Date.parse(copy.at) > STALE_MS;
			if (!old || copy.busy || !this.sources[id]) continue;
			const lease = await this.host.database.begin((tx) =>
				this.lease(tx, whose, id, "when it is old"),
			);
			if (!lease || lease === "busy") continue;
			this.fetch(lease);
			now[id] = { ...copy, busy: true };
		}
		return now;
	}

	/**
	 * Takes the right to ask a source, which nobody else has until this one is done. Undefined when
	 * it is asked for this owner already, or need not be; `busy` when it is asked for another one.
	 */
	async lease(
		tx: TransactionSQL,
		{ team, owner }: Scope,
		id: Id,
		when: "now" | "when it is old",
	): Promise<Lease | "busy" | undefined> {
		const source = this.sources[id];
		if (!source) return undefined;
		await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`web/space-source:${team}:${id}`}, 0))`;
		const others = await tx`SELECT 1 FROM web_space_sources
			WHERE team_id = ${team} AND source = ${id} AND owner_id <> ${owner}
			AND until > clock_timestamp()`;
		if (others.length) return "busy";
		const lease = crypto.randomUUID() as string;
		const [row]: { through: string | null; series: string[] | null }[] =
			await tx`INSERT INTO web_space_sources AS known
				(team_id, owner_id, source, lease, until, asked_at)
			VALUES (${team}, ${owner}, ${id}, ${lease},
				clock_timestamp() + make_interval(secs => ${LEASE_S}), clock_timestamp())
			ON CONFLICT (team_id, owner_id, source) DO UPDATE
				SET lease = excluded.lease, until = excluded.until, asked_at = excluded.asked_at
				WHERE coalesce(known.until <= clock_timestamp(), true) ${
					when === "now"
						? tx``
						: tx`AND known.asked_at <= clock_timestamp() - make_interval(secs => ${AGAIN_S})`
				}
			RETURNING through::text, series`;
		if (!row) return undefined;
		const newest: { series: string; day: string }[] =
			await tx`SELECT series, max(day)::text AS day FROM web_space_series
			WHERE team_id = ${team} AND owner_id = ${owner} AND source = ${id} GROUP BY series`;
		const days = this.#days(source, row, newest);
		return { id: lease, team, owner, source, ...days };
	}

	/**
	 * The days to ask for: those missing after the newest one of each series, and the last three
	 * before them, which can still have changed. A series that had none so far is asked for from the
	 * last answer on; all days a query can look back on, when one was never asked for.
	 */
	#days(
		{ series }: SpaceSource,
		known: { through: string | null; series: string[] | null },
		newest: readonly { series: string; day: string }[],
	): Pick<Lease, "from" | "to"> {
		const to = dayOf(new Date().toISOString(), this.#zone);
		const first = daysBefore(to, LIMITS.days - 1);
		const { through } = known;
		const ids = Object.keys(series);
		if (through === null || !ids.every((id) => known.series?.includes(id)))
			return { from: first, to };
		const [oldest = to] = [
			to,
			...ids.map(
				(id) => newest.find((one) => one.series === id)?.day ?? through,
			),
		].toSorted();
		const from = daysBefore(oldest, OPEN_DAYS);
		return { from: from > first ? from : first, to };
	}

	/** Asks the source in the background, keeps what it answers and tells that it is over. */
	fetch(lease: Lease): void {
		void this.#fetch(lease).finally(() => this.told(lease, lease.source.id));
	}

	async #fetch(lease: Lease): Promise<void> {
		const { source, owner, from, to } = lease;
		const place = { source: source.id };
		try {
			const signal = AbortSignal.any([
				this.#stopped.signal,
				AbortSignal.timeout(this.readMs),
			]);
			const answer = await inTime(
				() =>
					source.read({
						ownerId: owner,
						series: Object.keys(source.series),
						from,
						to,
						signal,
					}),
				signal,
			);
			const { numbers, dropped } = numbersOf(answer, lease);
			if (dropped)
				this.host.logger.warn(
					{ ...place, dropped },
					"a source answered with numbers that cannot be kept",
				);
			if (dropped && !numbers.length)
				throw new Error("nothing of the answer can be kept");
			await this.#keep(lease, numbers);
		} catch (error) {
			this.host.logger.warn(
				{ ...errorKind(error), ...place },
				"a source gave no answer",
			);
			await this.#release(lease);
		}
	}

	#keep({ id, team, owner, source, to }: Lease, numbers: DayNumber[]) {
		return this.host.database.begin(async (tx) => {
			const mine = await tx`UPDATE web_space_sources
				SET until = NULL, answered_at = clock_timestamp(), through = ${to}::text::date,
					series = ${tx.array(Object.keys(source.series), "TEXT")}
				WHERE team_id = ${team} AND owner_id = ${owner} AND source = ${source.id}
				AND lease = ${id} RETURNING 1`;
			// It took so long that another one asks by now.
			if (!mine.length || !numbers.length) return;
			await tx`INSERT INTO web_space_series (team_id, owner_id, source, series, day, value)
				SELECT ${team}, ${owner}, ${source.id}, series, day, value
				FROM jsonb_to_recordset(${JSON.stringify(numbers)}::text::jsonb)
					AS found (series text, day date, value double precision)
				ON CONFLICT (team_id, owner_id, source, series, day) DO UPDATE
				SET value = excluded.value, at = excluded.at`;
		});
	}

	async #release({ id, team, owner, source }: Lease): Promise<void> {
		try {
			await this.host.database`UPDATE web_space_sources SET until = NULL
				WHERE team_id = ${team} AND owner_id = ${owner} AND source = ${source.id} AND lease = ${id}`;
		} catch {
			// The lease ends by itself.
		}
	}

	get #zone(): string {
		return this.host.timeZone ?? "UTC";
	}

	stop(): void {
		this.#stopped.abort();
	}
}

/** The answer, or a refusal once the time is over, whether the source heeds the signal or not. */
function inTime<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const over = () => reject(new Error("the source took too long"));
		if (signal.aborted) return over();
		signal.addEventListener("abort", over, { once: true });
		Promise.resolve()
			.then(read)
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
