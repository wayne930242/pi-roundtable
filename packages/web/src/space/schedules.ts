import type { TransactionSQL } from "bun";
import {
	type Schedule,
	ScheduleError,
	type ScheduleRunRefusal,
} from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { teamOf } from "../pocket/access.ts";
import type { Scope } from "../pocket/store.ts";
import type { ScheduleAct, SpaceSchedule } from "./api-types.ts";
import { type Asker, markOf } from "./receipts.ts";
import { SpaceError } from "./refusal.ts";

/** What the store of the host says when a paused schedule's only time is over. */
const PASSED = "That time has passed. Set a new time before resuming.";

/** How long the end of the very same act is waited for, when it was asked for twice at once. */
const DOING_S = 5;

/** What a request was about to do to a schedule. */
export interface NotedAct {
	schedule: string;
	act: ScheduleAct;
	/** So short a time ago that it may be under way. */
	fresh: boolean;
}
/** The schedule that was acted on, and for a run when it was asked for. */
export interface Acted {
	schedule: number;
	run?: Date;
}

/** Whether a schedule is this owner's own. An old one names its creator by a user id that became a principal's. */
const isOwn = async (
	identity: Pick<OwnerAppOptions["identity"], "principal">,
	{ createdById: by }: Pick<Schedule, "createdById">,
	owner: string,
): Promise<boolean> =>
	by === owner || (await identity.principal(by))?.id === owner;

/** A schedule that was paused together with its Space. */
export interface Halted {
	title: string;
	/** What it was right after that: another one now, and somebody has been at it since. */
	mark?: string;
}
const lookOf = ({ channel, target, ...one }: Schedule): string =>
	markOf(
		channel,
		target,
		one.title,
		one.prompt,
		one.recurrence,
		one.nextRun.toISOString(),
		one.precheck ?? null,
		one.precheckScript ?? null,
		one.timeLimitMinutes ?? null,
	);

/** The schedules a Space of this owner may name, and he may press: his own. */
export async function ownSchedules(
	{ schedules, identity }: Pick<OwnerAppOptions, "schedules" | "identity">,
	owner: string,
): Promise<Schedule[]> {
	const own: Schedule[] = [];
	for (const schedule of (await schedules?.all()) ?? [])
		if (await isOwn(identity, schedule, owner)) own.push(schedule);
	return own;
}

/** The schedules a Space names. One of another person is as good as gone, for reading and for a press. */
export class SpaceSchedules {
	constructor(
		private readonly host: Pick<
			OwnerAppOptions,
			| "schedules"
			| "scheduleRuns"
			| "identity"
			| "changed"
			| "database"
			| "agents"
		>,
	) {}

	async #own(owner: string, name: string): Promise<Schedule | undefined> {
		if (!/^\d{1,9}$/.test(name)) return undefined;
		const found = await this.host.schedules?.get(Number(name));
		return found && (await isOwn(this.host.identity, found, owner))
			? found
			: undefined;
	}

	async view(owner: string, name: string): Promise<SpaceSchedule | null> {
		const found = await this.#own(owner, name);
		if (!found) return null;
		const asked = await this.#asked(owner, found);
		return {
			title: found.title,
			nextRun: found.paused ? null : found.nextRun.toISOString(),
			...(found.paused && { paused: true as const }),
			...(found.lastRun && { lastRun: found.lastRun.toISOString() }),
			...(found.lastStatus && { lastStatus: found.lastStatus }),
			...(asked && { asked }),
		};
	}

	/** The titles of his schedules that are not paused, by the name a Space has for them. */
	async running(owner: string): Promise<Map<string, string>> {
		const own = await ownSchedules(this.host, owner);
		return new Map(
			own.flatMap(({ id, title, paused }) =>
				paused ? [] : [[`${id}`, title] as const],
			),
		);
	}

	/** Pauses one with its Space. Undefined when it is gone; without a mark this host cannot pause it. */
	async halt(owner: string, name: string): Promise<Halted | undefined> {
		const found = await this.#own(owner, name);
		if (!found) return undefined;
		const { title } = found;
		try {
			if (!found.paused) await this.#pause(found, true);
		} catch (error) {
			if (!(error instanceof SpaceError)) throw error;
			return error.code === "gone" ? undefined : { title };
		}
		this.host.changed();
		const now = await this.#own(owner, name);
		return now && { title, mark: lookOf(now) };
	}

	/** Lets one go on that was paused with its Space, unless somebody has been at it since. */
	async goOn(owner: string, name: string, mark: string): Promise<void> {
		const found = await this.#own(owner, name);
		if (!found?.paused || lookOf(found) !== mark) return;
		try {
			await this.#pause(found, false);
		} catch (error) {
			// Its only time has passed meanwhile, so it stays as it is.
			if (!(error instanceof SpaceError)) throw error;
			return;
		}
		this.host.changed();
	}

	/** What became of the run last asked for in a Space, as long as the schedule itself does not tell. */
	async #asked(
		owner: string,
		{ id, lastRun }: Schedule,
	): Promise<SpaceSchedule["asked"]> {
		const { database, scheduleRuns } = this.host;
		const [row]: { request: string }[] =
			await database`SELECT request_id::text AS request FROM web_space_asked_runs
			WHERE team_id = ${teamOf(this.host) ?? ""} AND owner_id = ${owner} AND schedule_id = ${id}`;
		const run = row && (await scheduleRuns?.find(row.request));
		if (!run) return undefined;
		const { state, askedAt } = run;
		if (state === "waiting" || state === "running") return state;
		return state === "dropped" && !(lastRun && lastRun > askedAt)
			? state
			: undefined;
	}

	/** Pauses or resumes a schedule, or asks for a run of it now, which the request id makes one run. */
	async act(
		owner: string,
		name: string,
		act: ScheduleAct,
		requestId: string,
	): Promise<Acted> {
		const found = await this.#own(owner, name);
		if (!found) throw new SpaceError("gone");
		if (act !== "run") {
			await this.#pause(found, act === "pause");
			this.host.changed();
			return { schedule: found.id };
		}
		const answer = await this.host.scheduleRuns?.request(found.id, {
			requestId,
			by: owner,
		});
		if (!answer) throw new SpaceError("gone");
		if (!answer.ok) throw new SpaceError(answer.refused);
		this.host.changed();
		return (
			(await this.#run(owner, requestId)) ?? {
				schedule: found.id,
				run: new Date(),
			}
		);
	}

	/** The run this request asked for, or why it was refused then. */
	async #run(owner: string, requestId: string): Promise<Acted | undefined> {
		const run = await this.host.scheduleRuns?.find(requestId);
		if (run?.by !== owner) return undefined;
		if (run.state === "refused")
			throw new SpaceError((run.why ?? "gone") as ScheduleRunRefusal);
		return { schedule: run.schedule, run: run.askedAt };
	}

	/**
	 * What became of an act that was noted and has no receipt: undefined when it was not done, or when
	 * the schedule is another by now, so that nobody can tell.
	 */
	async became(
		owner: string,
		{ schedule, act }: NotedAct,
		requestId: string,
	): Promise<Acted | undefined> {
		if (act === "run") return this.#run(owner, requestId);
		const found = await this.#own(owner, schedule);
		if (!found) throw new SpaceError("gone");
		return Boolean(found.paused) === (act === "pause")
			? { schedule: found.id }
			: undefined;
	}

	/** Notes what this request is about to do. */
	async note(
		tx: TransactionSQL,
		{ team, me }: Asker,
		requestId: string,
		asked: string,
		{ schedule, act }: Pick<NotedAct, "schedule" | "act">,
	): Promise<void> {
		await tx`INSERT INTO web_space_asked_acts (team_id, person_id, request_id, asked, schedule, act)
			VALUES (${team}, ${me}, ${requestId}, ${asked}, ${schedule}, ${act}) ON CONFLICT DO NOTHING`;
	}

	/** What this very request was about to do before. */
	async noted(
		tx: TransactionSQL,
		{ team, me }: Asker,
		requestId: string,
		asked: string,
	): Promise<NotedAct | undefined> {
		const [row]: (NotedAct & { asked: string })[] =
			await tx`SELECT asked, schedule, act,
				at > clock_timestamp() - make_interval(secs => ${DOING_S}) AS fresh
			FROM web_space_asked_acts
			WHERE team_id = ${team} AND person_id = ${me} AND request_id = ${requestId}`;
		if (row && row.asked !== asked) throw new SpaceError("reused");
		return row;
	}

	/** It was refused, so nothing was done. */
	async forget({ team, me }: Asker, requestId: string): Promise<void> {
		await this.host.database`DELETE FROM web_space_asked_acts
			WHERE team_id = ${team} AND person_id = ${me} AND request_id = ${requestId}`;
	}

	async #pause({ id, channel }: Schedule, paused: boolean): Promise<void> {
		let after: Schedule | undefined;
		try {
			after = await this.host.schedules?.update(channel, id, { paused });
		} catch (error) {
			if (!(error instanceof ScheduleError)) throw error;
			throw new SpaceError(error.message === PASSED ? "passed" : "changed");
		}
		if (!after) throw new SpaceError("gone");
		// A store of the host's own may know no pause and pass the word over.
		if (Boolean(after.paused) !== paused)
			throw new SpaceError(paused ? "no_pause" : "changed");
	}

	/** Remembers which run was asked for here last, so that the Space can tell how it goes. */
	async remember(
		tx: TransactionSQL,
		{ team, owner }: Scope,
		{ schedule, run }: Acted,
		requestId: string,
	): Promise<void> {
		if (!run) return;
		await tx`INSERT INTO web_space_asked_runs AS known (team_id, owner_id, schedule_id, request_id, at)
			VALUES (${team}, ${owner}, ${schedule}, ${requestId}, ${run})
			ON CONFLICT (team_id, owner_id, schedule_id) DO UPDATE
			SET request_id = excluded.request_id, at = excluded.at WHERE known.at <= excluded.at`;
	}
}
