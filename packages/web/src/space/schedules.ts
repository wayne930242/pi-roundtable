import type { TransactionSQL } from "bun";
import { type Schedule, ScheduleError } from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { teamOf } from "../pocket/access.ts";
import type { Scope } from "../pocket/store.ts";
import type { ScheduleAct, SpaceSchedule } from "./api-types.ts";
import { SpaceError } from "./refusal.ts";

/** What the store of the host says when a paused schedule's only time is over. */
const PASSED = "That time has passed. Set a new time before resuming.";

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
		if (!found) return undefined;
		const { createdById: by } = found;
		// An old schedule names its creator by a user id that became a principal's.
		return by === owner ||
			(await this.host.identity.principal(by))?.id === owner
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

	/**
	 * Pauses or resumes a schedule, or asks for a run of it now. Done twice under one id it is done
	 * once: a pause is what it is, and a run is known by the id.
	 */
	async act(
		owner: string,
		name: string,
		act: ScheduleAct,
		requestId: string,
	): Promise<number> {
		const found = await this.#own(owner, name);
		if (!found) throw new SpaceError("gone");
		if (act === "run") {
			const answer = await this.host.scheduleRuns?.request(found.id, {
				requestId,
				by: owner,
			});
			if (!answer) throw new SpaceError("gone");
			if (!answer.ok) throw new SpaceError(answer.refused);
		} else await this.#pause(found, act === "pause");
		this.host.changed();
		return found.id;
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

	/** Remembers which run was asked for here, so that the Space can tell how it goes. */
	async remember(
		tx: TransactionSQL,
		{ team, owner }: Scope,
		schedule: number,
		requestId: string,
	): Promise<void> {
		await tx`INSERT INTO web_space_asked_runs (team_id, owner_id, schedule_id, request_id)
			VALUES (${team}, ${owner}, ${schedule}, ${requestId})
			ON CONFLICT (team_id, owner_id, schedule_id) DO UPDATE SET request_id = excluded.request_id`;
	}
}
