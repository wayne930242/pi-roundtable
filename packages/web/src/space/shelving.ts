import type { SQL, TransactionSQL } from "bun";
import type { Logger } from "pi-roundtable";
import { errorKind } from "../pocket/error-kind.ts";
import type { Scope } from "../pocket/store.ts";
import { type SpaceAccess, spacesOf } from "./access.ts";
import { lockTalk } from "./builder/turns.ts";
import type { Definitions } from "./definitions.ts";
import { LIMITS } from "./limits.ts";
import { partsOf } from "./parts.ts";
import { leaveReceipt, markOf, receiptOf } from "./receipts.ts";
import { SpaceError } from "./refusal.ts";
import type { SpaceSchedules } from "./schedules.ts";
import type { SpaceArchived, SpaceReturned } from "./share-types.ts";
import { countSpaces } from "./store.ts";

/**
 * What archiving a Space stopped, kept with it as `stopped`. The schedules are not kept in this
 * database's care, so each is noted before anything is done to it: whoever finds one to be `stop`ped
 * or to go `on` does so, also after the host fell over in between.
 */
interface Stopped {
	/** The request that archived it, by which its undo names it. */
	by: string;
	people: { id: string; since: string }[];
	schedules: Noted[];
	/** The request that brought it back with all of this. */
	undo?: string;
}
interface Noted {
	name: string;
	/** `stop` and `on`: to be done. `off`: it was paused with the Space. `going`: it could not be. */
	is: "stop" | "off" | "going" | "on";
	title?: string;
	mark?: string;
}
interface PutAway {
	by: string;
	/** His schedules that go on, by name. */
	running: ReadonlyMap<string, string>;
	before: Stopped | undefined;
}
type Again<T> = T & { again: boolean };

/** Archives a Space with its schedules and shares, and brings it back with or without them. */
export class Shelving {
	readonly #finishing = new Map<string, Promise<void>>();
	constructor(
		private readonly sql: SQL,
		private readonly definitions: Definitions,
		private readonly schedules: Pick<
			SpaceSchedules,
			"halt" | "goOn" | "view" | "running"
		>,
		private readonly logger: Pick<Logger, "warn">,
	) {}

	/** `people`: who saw it until now. */
	async archive(
		access: SpaceAccess,
		id: string,
		requestId: string,
	): Promise<Again<SpaceArchived> & { people: string[] }> {
		const asked = markOf(id, "archive");
		const running = await this.schedules.running(access.scope.owner);
		const first = await this.sql.begin(async (tx) => {
			const space = await lockTalk(tx, access, id);
			const before = await receiptOf<SpaceArchived>(
				tx,
				access,
				requestId,
				asked,
			);
			let people: string[] = [];
			if (!before) {
				const stopped = await stoppedOf(tx, access.scope, id);
				if (!space?.archivedAt)
					people = await this.#putAway(tx, access, id, {
						by: requestId,
						running,
						before: stopped,
					});
				else if (stopped?.by !== requestId) throw new SpaceError("archived");
			}
			await access.check(tx);
			return { before, people };
		});
		if (first.before) return { ...first.before, again: true, people: [] };
		await this.finish(access.scope, id);
		return this.sql.begin(async (tx) => {
			const space = await access.lock(tx, id);
			const before = await receiptOf<SpaceArchived>(
				tx,
				access,
				requestId,
				asked,
			);
			const { schedules = [] } = (await stoppedOf(tx, access.scope, id)) ?? {};
			const done = before ?? {
				rev: space.rev,
				paused: titles(schedules, "off"),
				going: titles(schedules, "going"),
			};
			if (!before) await leaveReceipt(tx, access, requestId, asked, done);
			await access.check(tx);
			return { ...done, again: false, people: first.people };
		}) as Promise<Again<SpaceArchived> & { people: string[] }>;
	}

	/** Takes it off the shelf, and notes whom that shuts out and which schedules are to be paused. */
	async #putAway(
		tx: TransactionSQL,
		access: SpaceAccess,
		id: string,
		{ by, running, before }: PutAway,
	): Promise<string[]> {
		const { team, owner } = access.scope;
		const shares: { id: string; since: Date }[] =
			await tx`DELETE FROM web_space_shares
			WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${id}
			RETURNING person_id AS id, since`;
		// One that an undo is about to let go on counts as one that goes on.
		const back = new Map(
			before?.schedules.flatMap(({ is, name, title = "" }) =>
				is === "on" ? [[name, title] as const] : [],
			),
		);
		const names = await this.#onlyHere(tx, access, id);
		const schedules = names.flatMap((name): Noted[] => {
			const title = running.get(name) ?? back.get(name);
			return title === undefined ? [] : [{ name, is: "stop", title }];
		});
		const stopped: Stopped = {
			by,
			people: shares.map(({ id, since }) => ({
				id,
				since: since.toISOString(),
			})),
			schedules,
		};
		await tx`UPDATE web_spaces SET archived_at = clock_timestamp(), rev = rev + 1,
			stopped = ${JSON.stringify(stopped)}::text::jsonb
			WHERE team_id = ${team} AND owner_id = ${owner} AND id = ${id}`;
		return shares.map(({ id }) => id);
	}

	/** The schedules this Space shows and no other live one of his does. */
	async #onlyHere(
		tx: TransactionSQL,
		{ scope: { team, owner } }: SpaceAccess,
		id: string,
	): Promise<string[]> {
		const here = new Set<string>();
		const elsewhere = new Set<string>();
		for (const space of await spacesOf(team, owner).all(tx, false)) {
			const live = await this.definitions
				.live(tx, space)
				.catch((error: unknown) => {
					// One that no version opens of shows no schedule.
					if (error instanceof SpaceError) return undefined;
					throw error;
				});
			for (const { props } of live ? partsOf(live.def, "Schedule") : [])
				(space.id === id ? here : elsewhere).add(props.schedule);
		}
		return [...here].filter((name) => !elsewhere.has(name));
	}

	/**
	 * Brings it back. With `undo`, the request that archived it, those who saw it see it again and
	 * its schedules go on, as far as nobody has been at them since.
	 */
	async restore(
		access: SpaceAccess,
		id: string,
		{ requestId, undo }: { requestId: string; undo: string | undefined },
	): Promise<Again<SpaceReturned>> {
		const { scope } = access;
		const asked = markOf(id, "restore", undo ?? null);
		await access.open(this.sql, id);
		// What is still to be paused is paused first: only then is known what there is to undo.
		await this.finish(scope, id);
		const was = (await stoppedOf(this.sql, scope, id))?.schedules ?? [];
		const alone = undo === undefined && (await this.#stillPaused(scope, was));
		const first = await this.sql.begin(async (tx) => {
			const space = await lockTalk(tx, access, id);
			const before = await receiptOf<SpaceReturned>(
				tx,
				access,
				requestId,
				asked,
			);
			let done = before;
			const stopped = await stoppedOf(tx, scope, id);
			const goesOn = !space?.archivedAt && stopped?.undo === requestId;
			if (!before && !goesOn) {
				if (!space?.archivedAt || (undo !== undefined && stopped?.by !== undo))
					throw new SpaceError("changed");
				if ((await countSpaces(tx, access)) >= LIMITS.spaces)
					throw new SpaceError("too_many");
				await bringBack(
					tx,
					scope,
					id,
					undo === undefined ? undefined : stopped,
					requestId,
				);
				if (alone) {
					done = { rev: space.rev + 1, paused: alone };
					await leaveReceipt(tx, access, requestId, asked, done);
				}
			}
			await access.check(tx);
			return { done, again: before !== undefined };
		});
		if (first.done) return { ...first.done, again: first.again };
		await this.finish(scope, id);
		const paused = await this.#stillPaused(scope, was);
		return this.sql.begin(async (tx) => {
			const space = await access.lock(tx, id);
			const before = await receiptOf<SpaceReturned>(
				tx,
				access,
				requestId,
				asked,
			);
			const done = before ?? { rev: space.rev, paused };
			if (!before) await leaveReceipt(tx, access, requestId, asked, done);
			await access.check(tx);
			return { ...done, again: false };
		}) as Promise<Again<SpaceReturned>>;
	}
	async #stillPaused({ owner }: Scope, noted: readonly Noted[]) {
		const now = await Promise.all(
			noted.map(({ name }) => this.schedules.view(owner, name)),
		);
		return now.flatMap((one) => (one?.paused ? [one.title] : []));
	}

	/**
	 * A press of a schedule that was under way while its Space was archived: what he pressed last is
	 * how the archive finds it. True when it is to be paused again.
	 */
	async pressed(
		tx: TransactionSQL,
		whose: Scope,
		id: string,
		{ name, act }: { name: string; act: "pause" | "resume" },
	): Promise<boolean> {
		const stopped = await stoppedOf(tx, whose, id);
		if (!stopped) return false;
		const others = stopped.schedules.filter((one) => one.name !== name);
		const again = act === "resume";
		await keep(tx, whose, id, {
			...stopped,
			schedules: again ? [...others, { name, is: "stop" }] : others,
		});
		return again;
	}

	/**
	 * Does what is noted of the schedules of a Space, and notes that it was done. One after the other
	 * for a Space, or the pause of an archive could come after its undo let the schedule go on.
	 */
	finish(whose: Scope, id: string): Promise<void> {
		const before = this.#finishing.get(id) ?? Promise.resolve();
		const mine = before
			.catch(() => {
				/* The one before told its own caller. */
			})
			.then(() => this.#finish(whose, id));
		this.#finishing.set(id, mine);
		return mine.finally(() => {
			if (this.#finishing.get(id) === mine) this.#finishing.delete(id);
		});
	}
	async #finish(whose: Scope, id: string): Promise<void> {
		const { schedules = [] } = (await stoppedOf(this.sql, whose, id)) ?? {};
		const done = new Map<string, Noted | undefined>();
		for (const noted of schedules) {
			const { name, is, mark = "" } = noted;
			if (is === "on") {
				await this.schedules.goOn(whose.owner, name, mark);
				done.set(name, undefined);
			} else if (is === "stop") {
				const halted = await this.schedules.halt(whose.owner, name);
				done.set(
					name,
					halted && { name, is: halted.mark ? "off" : "going", ...halted },
				);
			}
		}
		if (!done.size) return;
		await this.sql.begin(async (tx) => {
			await tx`SELECT 1 FROM web_spaces WHERE team_id = ${whose.team}
				AND owner_id = ${whose.owner} AND id = ${id} FOR UPDATE`;
			const now = await stoppedOf(tx, whose, id);
			if (!now) return;
			const left = now.schedules.flatMap((one) => {
				const was = schedules.find(({ name }) => name === one.name);
				// Somebody noted another thing to do meanwhile, which is still to be done.
				if (was?.is !== one.is || !done.has(one.name)) return [one];
				return done.get(one.name) ?? [];
			});
			await keep(tx, whose, id, { ...now, schedules: left });
		});
	}

	/** Does what a host that stopped in between has left to do. */
	async finishAll(team: string): Promise<void> {
		const rows: { owner: string; id: string }[] = await this
			.sql`SELECT owner_id AS owner, id::text FROM web_spaces
			WHERE team_id = ${team} AND (stopped->'schedules' @> '[{"is":"stop"}]'::jsonb
				OR stopped->'schedules' @> '[{"is":"on"}]'::jsonb)`;
		for (const { owner, id } of rows)
			await this.finish({ team, owner }, id).catch((error: unknown) =>
				this.logger.warn(
					{ ...errorKind(error), space: id },
					"the schedules of an archived Space were not seen to",
				),
			);
	}
}

const titles = (schedules: readonly Noted[], of: Noted["is"]): string[] =>
	schedules.flatMap(({ is, title }) => (is === of && title ? [title] : []));
/** What was paused goes on; what never was paused needs nothing. */
const onAgain = ({ schedules }: Stopped): Noted[] =>
	schedules.flatMap((one) => (one.is === "off" ? [{ ...one, is: "on" }] : []));

async function stoppedOf(
	sql: SQL | TransactionSQL,
	{ team, owner }: Scope,
	id: string,
): Promise<Stopped | undefined> {
	const [row]: { stopped: Stopped | null }[] =
		await sql`SELECT stopped FROM web_spaces
		WHERE team_id = ${team} AND owner_id = ${owner} AND id = ${id}`;
	return row?.stopped ?? undefined;
}
async function keep(
	tx: TransactionSQL,
	{ team, owner }: Scope,
	id: string,
	stopped: Stopped,
): Promise<void> {
	await tx`UPDATE web_spaces SET stopped = ${JSON.stringify(stopped)}::text::jsonb
		WHERE team_id = ${team} AND owner_id = ${owner} AND id = ${id}`;
}

/** Puts it on the shelf again: alone, or with those who saw it and its schedules noted to go on. */
async function bringBack(
	tx: TransactionSQL,
	{ team, owner }: Scope,
	id: string,
	stopped: Stopped | undefined,
	undo: string,
): Promise<void> {
	for (const { id: person, since } of stopped?.people ?? [])
		await tx`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id, since)
			VALUES (${team}, ${owner}, ${id}, ${person}, ${since}::text::timestamptz)
			ON CONFLICT DO NOTHING`;
	const after = stopped && { ...stopped, undo, schedules: onAgain(stopped) };
	await tx`UPDATE web_spaces SET archived_at = NULL, rev = rev + 1,
		stopped = ${after ? JSON.stringify(after) : null}::text::jsonb
		WHERE team_id = ${team} AND owner_id = ${owner} AND id = ${id}`;
}
