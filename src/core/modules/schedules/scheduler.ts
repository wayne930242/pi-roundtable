import type {
	BackgroundRunsAs,
	ScheduledOutcome,
} from "../../contract/channels.ts";
import { messages } from "../../i18n/index.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { Logger } from "../../kernel/log.ts";
import type { HoldCheck } from "../../plugin-api/holds.ts";
import type { ScheduleStore } from "../../plugin-api/services.ts";
import type { DirectChannels } from "../../presence/direct-channels.ts";
import {
	type PrecheckFinding,
	type PrecheckRegistry,
	SCRIPT_PRECHECK,
} from "./prechecks.ts";
import { nextRun, nextStandingRun } from "./recurrence.ts";
import { type FiringOptions, ScheduleFirings } from "./schedule-firings.ts";
import { revisionOf } from "./schedule-occurrences.ts";
import { SchedulePrechecks } from "./schedule-prechecks.ts";
import type { PgScheduleRuns, StartedRun } from "./schedule-run-now.ts";
import type { Schedule } from "./schedule-store.ts";
import { watchSchedule } from "./schedule-withdrawal.ts";
import type { StandingTiming } from "./standing.ts";

export type { ScheduledOutcome };

export interface ScheduledRunner {
	/** Runs one due schedule in its channel and posts the answer there, with what its precheck found; never rejects. */
	runScheduled(
		schedule: Schedule,
		firedAt: Date,
		finding?: PrecheckFinding,
	): Promise<ScheduledOutcome>;
	/**
	 * Who the schedule's turn would run as now, asked before its precheck: a precheck runs only for
	 * a creator who may run the turn, at the tier it would run at. Throws when that cannot be told.
	 */
	runsAs(schedule: Schedule): Promise<BackgroundRunsAs>;
}

/** How long stop waits for running prechecks to clean up after aborting them. */
export const PRECHECK_STOP_MS = 15_000;

/** A run found this late, for example after the service was down, is skipped instead of run. */
export const LATE_LIMIT_MS = 12 * 3_600_000;

export interface SchedulerOptions {
	store: Pick<ScheduleStore, "due" | "claim" | "recordStatus"> &
		Partial<Pick<ScheduleStore, "get">>;
	/** Scope refusals are private: never use the schedule channel's public note. */
	directChannels?: Pick<DirectChannels, "notify">;
	runner: ScheduledRunner;
	approvals?: FiringOptions;
	/** Runs asked for by hand: started after the due ones, never beside another run of their schedule. */
	runs?: Pick<PgScheduleRuns, "begin" | "waiting" | "take">;
	standing?: (now: Date) => Promise<StandingTiming[]>;
	/** The host's prechecks and script runner; without them, a schedule that has one runs with that as its error. */
	prechecks?: Pick<PrecheckRegistry, "get"> &
		Partial<Pick<PrecheckRegistry, "scriptRunner">>;
	/**
	 * The host's hold rules, read when a script saved before its tools were recorded runs: it runs
	 * only if it calls no held tool. Without them, such a script does not run.
	 */
	holds?: () => HoldCheck;
	/** Posts a skipping precheck's note in the schedule's channel as the bot's own message, which starts no turn. */
	notify?: (schedule: Schedule, note: string) => Promise<void>;
	/**
	 * Whether the host is shutting down. A due schedule is then left unclaimed, so it stays due and
	 * fires after the next start, if it is not too late by then (LATE_LIMIT_MS), instead of being
	 * moved on to its next run and its turn refused.
	 */
	draining?: () => boolean;
	logger: Logger;
	intervalMs?: number;
	/** Replaceable in tests. */
	now?: () => Date;
}

const STATUS_CHARS = 300;

function statusText(outcome: ScheduledOutcome): string {
	switch (outcome.status) {
		case "ran":
			return "ran";
		case "failed":
			return `failed: ${outcome.error}`;
		case "skipped":
			return `skipped: ${outcome.reason}`;
		default:
			return outcome satisfies never;
	}
}

/** How the precheck let the turn run, before the turn's own outcome. */
function precheckPrefix(finding: PrecheckFinding | undefined): string {
	if (!finding) return "";
	return "error" in finding
		? `precheck failed (${finding.error}), woke; `
		: "woken by precheck; ";
}

/**
 * Checks for due schedules on an interval. Each due schedule is claimed first, moved to its
 * next run or deleted, so a slow or failing run never fires twice; missed runs are not caught up.
 */
export class Scheduler {
	readonly #options: SchedulerOptions;
	readonly #running = new Set<Promise<void>>();
	readonly #stopping = new AbortController();
	readonly #prechecks: SchedulePrechecks;
	readonly #firings?: ScheduleFirings;
	#timer: ReturnType<typeof setInterval> | undefined;
	#ticking = false;

	constructor(options: SchedulerOptions) {
		this.#options = options;
		if (options.approvals)
			this.#firings = new ScheduleFirings(
				options.approvals,
				this.#stopping.signal,
				options.logger,
				options.now,
			);
		this.#prechecks = new SchedulePrechecks({
			prechecks: options.prechecks,
			holds: options.holds,
			logger: options.logger,
			signal: this.#stopping.signal,
		});
	}

	start(): void {
		this.#timer = setInterval(
			() => void this.tick(),
			this.#options.intervalMs ?? 30_000,
		);
		void this.tick();
	}

	/**
	 * Stops checking, aborts running prechecks, and waits up to PRECHECK_STOP_MS for them to clean
	 * up, so a sandboxed script never outlives the host. A turn already running is left to the
	 * host's drain; no precheck that ends now starts one.
	 */
	async stop(): Promise<void> {
		clearInterval(this.#timer);
		this.#stopping.abort();
		await this.#prechecks.drain(PRECHECK_STOP_MS);
	}

	#draining(): boolean {
		return this.#options.draining?.() ?? false;
	}

	/** Claims every due schedule and starts its run; runs continue after tick resolves. */
	async tick(): Promise<void> {
		if (this.#ticking || this.#stopping.signal.aborted || this.#draining())
			return;
		this.#ticking = true;
		const { store, runs, logger } = this.#options;
		try {
			const now = this.#options.now?.() ?? new Date();
			const started = new Set<number>();
			for (const due of await store.due(now)) {
				if (this.#stopping.signal.aborted || this.#draining()) break;
				const run = await runs?.begin(due.id);
				// A run someone asked for still goes: this one stays due and follows it.
				if (runs && !run) continue;
				started.add(due.id);
				await this.#start(due, nextRun(due.recurrence, now), now, run);
			}
			await this.#requested(now, started);
			await this.#standing(now);
			if (this.#firings && !this.#stopping.signal.aborted && !this.#draining())
				await this.#firings.retention.sweep(now);
		} catch (error) {
			logger.error({ err: error }, "schedule check failed");
		} finally {
			this.#ticking = false;
		}
	}

	/** Starts the runs asked for, but for the schedules whose due run this check has just started. */
	async #requested(now: Date, started: ReadonlySet<number>): Promise<void> {
		const { runs, logger } = this.#options;
		if (!runs) return;
		try {
			for (const { requestId, schedule: id } of await runs.waiting()) {
				if (this.#stopping.signal.aborted || this.#draining()) break;
				if (started.has(id)) continue;
				const taken = await runs.take(requestId, id);
				if (!taken) continue;
				const { schedule, run } = taken;
				await this.#start(schedule, schedule.nextRun, now, run, true);
			}
		} catch (err) {
			logger.error({ err }, "runs asked for not started");
		}
	}

	/**
	 * Claims a schedule, moving it to `next`, and starts its run. One asked for keeps its next run,
	 * so it is claimed with the one it has, and cannot be late.
	 */
	async #start(
		due: Schedule,
		next: Date | undefined,
		now: Date,
		run?: StartedRun,
		asked = false,
	): Promise<void> {
		const { store, logger } = this.#options;
		let going = false;
		let status: string | undefined;
		try {
			const claimed = this.#firings
				? await this.#firings.claim(due, next, now)
				: await store.claim(due, next, now);
			if (!claimed) return;
			const schedule = claimed === true ? due : claimed.schedule;
			if (this.#stopping.signal.aborted) {
				status = await this.#record(
					schedule,
					"skipped: the host stopped before its run",
				);
				return;
			}
			if (
				!asked &&
				now.getTime() - schedule.nextRun.getTime() > LATE_LIMIT_MS
			) {
				logger.warn(
					{ schedule: schedule.id, due: schedule.nextRun },
					"schedule missed its run",
				);
				status = "skipped: missed while offline";
				await store.recordStatus(schedule.id, status);
				return;
			}
			watchSchedule(schedule, next, store);
			going = true;
			this.#track(
				this.#fire(
					schedule,
					now,
					claimed === true ? undefined : claimed.prepare,
				)
					.catch((err: unknown) => {
						logger.warn({ schedule: schedule.id, err }, "schedule failed");
						return this.#record(
							schedule,
							"failed: schedule could not be dispatched",
						);
					})
					.then((ended) => run?.end(ended)),
			);
		} finally {
			if (!going) await run?.end(status);
		}
	}

	#track(work: Promise<void>) {
		const run = work.finally(() => this.#running.delete(run));
		this.#running.add(run);
	}

	async #standing(now: Date) {
		const { standing, logger } = this.#options;
		const stopping = () => this.#stopping.signal.aborted || this.#draining();
		if (!standing || stopping()) return;
		for (const timing of await standing(now)) {
			if (stopping()) break;
			const start = await timing.claim(
				nextStandingRun(timing.recurrence, now, timing.timeZone),
			);
			if (!start || stopping()) continue;
			if (now.getTime() - timing.nextRun.getTime() > LATE_LIMIT_MS) {
				logger.warn({ due: timing.nextRun }, "standing task missed its run");
				continue;
			}
			this.#track(
				start(stopping).catch((err: unknown) => {
					logger.error({ err }, "standing task dispatch failed");
				}),
			);
		}
	}

	/** Resolves once every started run has finished. */
	async idle(): Promise<void> {
		// pi-lens-ignore: no-single-promise-in-promise-methods — the spread holds every run in flight, none to many; it is not one promise
		await Promise.all([...this.#running]);
	}

	async #fire(
		schedule: Schedule,
		firedAt: Date,
		prepare?: NonNullable<
			Awaited<ReturnType<ScheduleFirings["claim"]>>
		>["prepare"],
	): Promise<string> {
		const { runner, logger } = this.#options;
		const bound = prepare ? await prepare() : undefined;
		if (bound && "skipped" in bound)
			return this.#record(schedule, `skipped: ${bound.skipped}`);
		if (this.#stopping.signal.aborted)
			return this.#record(schedule, "skipped: the host stopped before its run");
		let finding: PrecheckFinding | undefined;
		const name =
			schedule.precheck ??
			(schedule.precheckScript ? SCRIPT_PRECHECK : undefined);
		if (name) {
			// A creator who may not run the turn now, such as one disabled, runs no precheck either.
			const runs = bound ?? (await this.#runsAs(schedule));
			if (this.#stopping.signal.aborted)
				return this.#record(
					schedule,
					"skipped: the host stopped before its run",
				);
			if ("skipped" in runs) {
				logger.info(
					{ schedule: schedule.id, reason: runs.skipped },
					"schedule skipped before its precheck",
				);
				return this.#record(schedule, `skipped: ${runs.skipped}`);
			}
			const { id, principalId, tier } = runs.speaker;
			const current = async () => {
				if (
					this.#stopping.signal.aborted ||
					this.#draining() ||
					id !== schedule.createdById ||
					!principalId?.trim() ||
					principalId === SYSTEM_PRINCIPAL
				)
					return false;
				if (bound) return bound.current();
				const fresh = await this.#runsAs(schedule);
				return (
					"speaker" in fresh &&
					fresh.speaker.id === id &&
					fresh.speaker.principalId === principalId &&
					fresh.speaker.tier === tier
				);
			};
			const verify = async () => {
				if (!(await current())) return false;
				// A one-shot was consumed by claim. For a recurring row, reject even an edit back.
				if (schedule.recurrence.kind !== "once") {
					const live = await this.#options.store.get?.(schedule.id);
					if (
						!live ||
						!revisionOf(schedule) ||
						revisionOf(live) !== revisionOf(schedule)
					)
						return false;
				}
				return !this.#stopping.signal.aborted && !this.#draining();
			};
			const decision = await this.#prechecks.run(
				bound || schedule.precheckScript ? structuredClone(schedule) : schedule,
				name,
				bound ? new Date(firedAt) : firedAt,
				tier,
				verify,
			);
			if (this.#stopping.signal.aborted)
				return this.#record(
					schedule,
					"skipped: the host stopped during its precheck",
				);
			if (decision.kind === "refused") {
				const { directChannels } = this.#options;
				try {
					if (directChannels && principalId && (await verify()))
						await directChannels.notify(
							schedule.channel,
							principalId,
							messages().precheckScopeRefused(schedule.id),
						);
				} catch {
					logger.warn(
						{ schedule: schedule.id },
						"precheck refusal could not be delivered",
					);
				}
				return this.#record(
					schedule,
					"skipped: precheck approval scope not verified",
				);
			}
			if (decision.kind === "skip") return this.#skip(schedule, decision.note);
			finding =
				decision.kind === "wake"
					? { precheck: name, context: decision.context }
					: { precheck: name, error: decision.error };
		}
		logger.info(
			{
				schedule: schedule.id,
				channel: schedule.channel,
				target: schedule.target,
			},
			"schedule firing",
		);
		const outcome = bound
			? await bound.run(finding)
			: await runner.runScheduled(schedule, firedAt, finding);
		logger.info({ schedule: schedule.id, outcome }, "schedule finished");
		return this.#record(
			schedule,
			`${precheckPrefix(finding)}${statusText(outcome)}`,
		);
	}

	/** Who the schedule runs as; a failure to tell is a reason to skip it, as its turn would not run. */
	async #runsAs(schedule: Schedule): Promise<BackgroundRunsAs> {
		try {
			return await this.#options.runner.runsAs(schedule);
		} catch (error) {
			return {
				skipped: `whom it runs as could not be checked (${error instanceof Error ? error.message : String(error)})`,
			};
		}
	}

	/** Records a run the precheck skipped and posts its note; a note that cannot be posted is logged. */
	async #skip(schedule: Schedule, note: string | undefined): Promise<string> {
		const { notify, logger } = this.#options;
		if (note && notify)
			await notify(schedule, note).catch((error: unknown) =>
				logger.warn(
					{ schedule: schedule.id, err: error },
					"precheck note not posted",
				),
			);
		return this.#record(
			schedule,
			note ? `skipped by precheck (${note})` : "skipped by precheck",
		);
	}

	/** Records how a run ended, and answers with the status as the schedule keeps it. */
	async #record(schedule: Schedule, status: string): Promise<string> {
		const { store, logger } = this.#options;
		const kept = status.slice(0, STATUS_CHARS);
		await store
			.recordStatus(schedule.id, kept)
			.catch((error: unknown) =>
				logger.error(
					{ schedule: schedule.id, err: error },
					"schedule status not saved",
				),
			);
		return kept;
	}
}
