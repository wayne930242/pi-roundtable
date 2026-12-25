import { isDeepStrictEqual } from "node:util";
import type { SQL, TransactionSQL } from "bun";
import type { Logger } from "pi-roundtable";
import { errorKind } from "../pocket/error-kind.ts";
import type { Scope } from "../pocket/store.ts";
import { type OpenSpace, type SpaceAccess, spacesOf } from "./access.ts";
import { lockTalk } from "./builder/turns.ts";
import type { Definitions } from "./definitions.ts";
import { LIMITS } from "./limits.ts";
import { partsOf } from "./parts.ts";
import { leaveReceipt, markOf, receiptOf } from "./receipts.ts";
import { SpaceError } from "./refusal.ts";
import type { PausedFor, SpaceSchedules } from "./schedules.ts";
import type {
	SpaceArchived,
	SpaceChanged,
	SpaceReturned,
} from "./share-types.ts";
import { countSpaces } from "./store.ts";

/**
 * What archiving a Space took away, kept with it as `stopped`. The schedules are not kept in this
 * database's care, so each is noted before anything is done to it: whoever finds one to be `stop`ped
 * or to go `on` does so, also after the host fell over in between. It is for the undo alone: how
 * the schedules stand is asked of them, and not read here.
 */
interface Stopped {
	/** The request that archived it, by which its undo names it. */
	by: string;
	/** Who saw it. `over`: he was stopped since, so that nothing brings him back. */
	people: { id: string; since: string; over?: true }[];
	schedules: Noted[];
}
interface Noted extends PausedFor {
	name: string;
	/** `stop` and `on`: to be done. `off`: it was paused with the Space. `going`: it could not be. */
	is: "stop" | "off" | "going" | "on";
	/** Tells one that was noted a second time from the first. */
	anew?: string;
}
/** How a Space's schedules stand now, by title. */
type Standing = Pick<SpaceArchived, "paused" | "going">;
/** What an undo says of itself, however often it is asked for. */
type Returned = SpaceChanged & Pick<SpaceReturned, "less">;

/** Archives a Space with its schedules and shares, and brings it back with or without them. */
export class Shelving {
	readonly #finishing = new Map<string, Promise<void>>();
	constructor(
		private readonly sql: SQL,
		private readonly definitions: Definitions,
		private readonly schedules: Pick<SpaceSchedules, "halt" | "goOn" | "view">,
		private readonly logger: Pick<Logger, "warn">,
	) {}

	/** `gone` hears who saw it until now as soon as they do not, whatever becomes of its schedules. */
	async archive(
		access: SpaceAccess,
		id: string,
		requestId: string,
		gone: (people: string[]) => void,
	): Promise<SpaceArchived> {
		const { scope } = access;
		const asked = markOf(id, "archive");
		const { done, people } = await this.sql.begin(async (tx) => {
			const space = await lockTalk(tx, access, id);
			let done = await receiptOf<SpaceChanged>(tx, access, requestId, asked);
			let people: string[] | undefined;
			if (space && !done && !space.archivedAt) {
				people = await this.#putAway(tx, scope, space, requestId);
				done = { rev: space.rev + 1 };
				await leaveReceipt(tx, access, requestId, asked, done);
			}
			await access.check(tx);
			return { done, people };
		});
		if (people) gone(people);
		// Whoever asks, and also for one that is archived already: nobody hears so while it is half done.
		await this.finish(scope, id);
		if (!done) throw new SpaceError("archived");
		return { ...done, ...(await this.#standing(access, id)) };
	}

	/** Takes it off the shelf, and notes whom that shuts out and which schedules are to be paused. */
	async #putAway(
		tx: TransactionSQL,
		scope: Scope,
		space: OpenSpace,
		by: string,
	): Promise<string[]> {
		const { team, owner } = scope;
		const { id } = space;
		const shares: { id: string; since: Date }[] =
			await tx`DELETE FROM web_space_shares
			WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${id}
			RETURNING person_id AS id, since`;
		// One that an undo has still to let go on is this one's to stop, and to let go on later.
		const back = ((await stoppedOf(tx, scope, id))?.schedules ?? []).filter(
			({ is }) => is === "on",
		);
		const shown = await this.#shownBy(tx, space);
		const schedules = [...shown].map((name): Noted => {
			const { by: first = by, mark } =
				back.find((one) => one.name === name) ?? {};
			return { name, is: "stop", by: first, ...(mark && { mark }) };
		});
		const stopped: Stopped = {
			by,
			people: shares.map(({ id, since }) => ({
				id,
				since: since.toISOString(),
			})),
			schedules: [...schedules, ...back.filter(({ name }) => !shown.has(name))],
		};
		await tx`UPDATE web_spaces SET archived_at = clock_timestamp(), rev = rev + 1,
			stopped = ${JSON.stringify(stopped)}::text::jsonb
			WHERE team_id = ${team} AND owner_id = ${owner} AND id = ${id}`;
		return shares.map(({ id }) => id);
	}

	/** The schedules a Space shows; none for one that no version opens of. */
	async #shownBy(
		sql: SQL | TransactionSQL,
		space: OpenSpace,
	): Promise<Set<string>> {
		try {
			const { def } = await this.definitions.live(sql, space);
			return new Set(
				partsOf(def, "Schedule").map(({ props }) => props.schedule),
			);
		} catch (error) {
			if (error instanceof SpaceError) return new Set();
			throw error;
		}
	}
	/** Those that a Space on his shelf shows, which are not to stop with another one. */
	async #onShelf({ team, owner }: Scope): Promise<Set<string>> {
		const names = new Set<string>();
		for (const space of await spacesOf(team, owner).all(this.sql, false))
			for (const name of await this.#shownBy(this.sql, space)) names.add(name);
		return names;
	}

	/** Asked of the schedules themselves, once all that was to be done to them is done. */
	async #standing(access: SpaceAccess, id: string): Promise<Standing> {
		const { scope } = access;
		const space = await access.open(this.sql, id);
		const noted = (await stoppedOf(this.sql, scope, id))?.schedules ?? [];
		const standing: Standing = { paused: [], going: [] };
		for (const name of await this.#shownBy(this.sql, space)) {
			const now = await this.schedules.view(scope.owner, name);
			if (now?.paused) standing.paused.push(now.title);
			else if (noted.some((one) => one.name === name && one.is === "going"))
				standing.going.push(now?.title ?? "");
		}
		return standing;
	}

	/**
	 * Brings it back. With `undo`, the request that archived it, those who saw it see it again and
	 * its schedules go on, as far as nobody has been at them since.
	 */
	async restore(
		access: SpaceAccess,
		id: string,
		{ requestId, undo }: { requestId: string; undo: string | undefined },
	): Promise<Omit<SpaceReturned, "people">> {
		const { scope } = access;
		const asked = markOf(id, "restore", undo ?? null);
		await access.open(this.sql, id);
		// What is still to be paused is paused first: only then is known what there is to undo.
		await this.finish(scope, id);
		const done = await this.sql.begin(async (tx) => {
			const space = await lockTalk(tx, access, id);
			let done = await receiptOf<Returned>(tx, access, requestId, asked);
			if (!done) {
				const stopped = await stoppedOf(tx, scope, id);
				if (!space?.archivedAt || (undo !== undefined && stopped?.by !== undo))
					throw new SpaceError("changed");
				if ((await countSpaces(tx, access)) >= LIMITS.spaces)
					throw new SpaceError("too_many");
				const back = undo === undefined ? undefined : stopped;
				await bringBack(tx, scope, id, back);
				const less = back?.people.some(({ over }) => over);
				done = { rev: space.rev + 1, ...(less && { less }) };
				await leaveReceipt(tx, access, requestId, asked, done);
			}
			await access.check(tx);
			return done;
		});
		await this.finish(scope, id);
		const { paused } = await this.#standing(access, id);
		return { ...done, paused };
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
		const { by } = stopped;
		const others = stopped.schedules.filter((one) => one.name !== name);
		const again = act === "resume";
		const anew = crypto.randomUUID();
		await keep(tx, whose, id, {
			...stopped,
			schedules: again ? [...others, { name, is: "stop", by, anew }] : others,
		});
		return again;
	}

	/**
	 * Does what is noted of the schedules of a Space, and notes that it was done. One after the other
	 * for an owner, whose Spaces may show the same schedule: the pause of an archive never comes after
	 * an undo has let the schedule go on.
	 */
	finish(whose: Scope, id: string): Promise<void> {
		const key = JSON.stringify([whose.team, whose.owner]);
		const before = this.#finishing.get(key) ?? Promise.resolve();
		const mine = before
			.catch(() => {
				/* The one before told its own caller. */
			})
			.then(() => this.#finish(whose, id));
		this.#finishing.set(key, mine);
		return mine.finally(() => {
			if (this.#finishing.get(key) === mine) this.#finishing.delete(key);
		});
	}
	async #finish(whose: Scope, id: string): Promise<void> {
		const { schedules = [] } = (await stoppedOf(this.sql, whose, id)) ?? {};
		const open = schedules.filter(({ is }) => is === "stop" || is === "on");
		if (!open.length) return;
		const needed = await this.#onShelf(whose);
		const done = new Map<Noted, Noted | undefined>();
		const failed: unknown[] = [];
		for (const one of open)
			try {
				done.set(one, await this.#seeTo(whose.owner, one, needed));
			} catch (error) {
				// The others are seen to all the same, and this one the next time.
				failed.push(error);
			}
		if (done.size)
			await this.sql.begin(async (tx) => {
				await tx`SELECT 1 FROM web_spaces WHERE team_id = ${whose.team}
					AND owner_id = ${whose.owner} AND id = ${id} FOR UPDATE`;
				const now = await stoppedOf(tx, whose, id);
				if (!now) return;
				const left = now.schedules.flatMap((one) => {
					// Another thing to do that somebody noted meanwhile is still to be done.
					const [seen] = [...done].filter(([was]) =>
						isDeepStrictEqual(was, one),
					);
					return seen ? (seen[1] ?? []) : [one];
				});
				await keep(tx, whose, id, { ...now, schedules: left });
			});
		if (failed.length) throw failed[0];
	}
	/** Undefined when there is nothing of it to be undone any more. */
	async #seeTo(
		owner: string,
		{ name, is, by, mark }: Noted,
		needed: ReadonlySet<string>,
	): Promise<Noted | undefined> {
		if (is === "stop" && !needed.has(name)) {
			const halted = await this.schedules.halt(owner, name, { by, mark });
			return halted && { name, by, ...halted };
		}
		if (mark) await this.schedules.goOn(owner, name, { by, mark });
		return undefined;
	}

	/** Does what was left undone, by a store that failed or a host that stopped in between. */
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

/** He is stopped while the Space is archived: the undo of that does not give it to him again. */
export async function stopReturn(
	tx: TransactionSQL,
	whose: Scope,
	id: string,
	person: string,
): Promise<void> {
	const stopped = await stoppedOf(tx, whose, id);
	if (!stopped?.people.some((one) => one.id === person)) return;
	await keep(tx, whose, id, {
		...stopped,
		people: stopped.people.map((one) =>
			one.id === person ? { ...one, over: true } : one,
		),
	});
}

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
): Promise<void> {
	for (const { id: person, since, over } of stopped?.people ?? [])
		if (!over)
			await tx`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id, since)
				VALUES (${team}, ${owner}, ${id}, ${person}, ${since}::text::timestamptz)
				ON CONFLICT DO NOTHING`;
	// What was paused goes on; what never was paused needs nothing.
	const on = (stopped?.schedules ?? []).flatMap((one): Noted[] =>
		one.is === "off" ? [{ ...one, is: "on" }] : [],
	);
	const left = on.length &&
		stopped && { ...stopped, people: [], schedules: on };
	await tx`UPDATE web_spaces SET archived_at = NULL, rev = rev + 1,
		stopped = ${left ? JSON.stringify(left) : null}::text::jsonb
		WHERE team_id = ${team} AND owner_id = ${owner} AND id = ${id}`;
}
