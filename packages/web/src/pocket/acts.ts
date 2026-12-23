import type { SQL, TransactionSQL } from "bun";
import { missing } from "../app/task-http.ts";
import { storedJson } from "../host/stored-json.ts";
import type { ActsAsked, Fields } from "./input.ts";
import type { Check, Scope } from "./store.ts";
import type {
	PocketAct,
	PocketActChange,
	PocketActsPage,
	PocketSettleInput,
	PocketWords,
} from "./types.ts";

/**
 * Who changes a note for its owner, and where. The id is the request's own: when it comes again for
 * the same note, nothing changes.
 */
export type Act = Pick<
	PocketAct,
	"id" | "agent" | "cause" | "caller" | "place" | "surface" | "turnId"
>;

/** What an act did to its note. */
type Deed = Pick<PocketAct, "note" | "fromVersion" | "toVersion"> &
	(
		| { kind: Exclude<PocketAct["kind"], "edit"> }
		| { kind: "edit"; before: Fields; after: Fields }
	);

/** The named acts as they are now, and the notes of those whose word is another than before. */
interface Settled {
	acts: PocketAct[];
	notes: string[];
}

const WORDS = ["title", "body", "color", "pinned"] as const;

/** An act as its row has it: what may be absent is null, and `reply` says nothing before the turn has ended. */
type ActRow<Kind extends PocketAct = PocketAct> = Kind & {
	ended: boolean;
	reply: number | null;
};

function actOf<Kind extends PocketAct>(row: ActRow<Kind>) {
	const { ended, reply, surface, turnId, ...act } = row;
	return {
		...act,
		...(surface && { surface }),
		...(turnId && { turnId }),
		...(ended && { reply }),
	};
}

/** What `next` changes of a note: those fields only, as they were and as they become. */
export function changeOf(old: PocketWords, next: Fields) {
	const names = WORDS.filter(
		(name) => next[name] !== undefined && next[name] !== old[name],
	);
	const of = (note: Fields): Fields =>
		Object.fromEntries(names.map((name) => [name, note[name]]));
	return { fields: names, before: of(old), after: of(next) };
}

/** Writes an act, in the transaction of the change it tells of. */
export async function recordAct(
	tx: TransactionSQL,
	{ team, owner }: Scope,
	{
		id,
		agent,
		cause = null,
		caller,
		place,
		surface = null,
		turnId = null,
	}: Act,
	deed: Deed,
) {
	const { note, kind, fromVersion, toVersion } = deed;
	const json = (side: "before" | "after") =>
		deed.kind === "edit" ? JSON.stringify(deed[side]) : null;
	await tx`INSERT INTO web_pocket_acts
		(team_id, owner_id, id, note_id, kind, agent, cause, caller, place, surface, turn_id, from_version, to_version, before, after)
		VALUES (${team},${owner},${id},${note},${kind},${agent},${cause},${caller},${place},${surface},${turnId},${fromVersion},${toVersion},
			${json("before")}::text::jsonb,${json("after")}::text::jsonb)`;
}

/** Whether this very request changed the note before. */
export async function isMade(
	tx: TransactionSQL,
	{ team, owner }: Scope,
	{ id }: Act,
	note: string,
) {
	const rows = await tx`SELECT 1 FROM web_pocket_acts
		WHERE team_id=${team} AND owner_id=${owner} AND id=${id} AND note_id=${note}`;
	return rows.length > 0;
}

/**
 * Keeps which message the turn of some acts ended with, null for none, and names their notes. What
 * was kept first stays. It holds the rows in the order `settle` does, so neither waits for the other.
 */
export async function endActs(
	sql: SQL,
	{ team, owner }: Scope,
	ids: readonly string[],
	reply: number | null,
): Promise<string[]> {
	const rows: { note: string }[] = await sql.begin(async (tx) => {
		const named = () =>
			tx`team_id=${team} AND owner_id=${owner} AND id=ANY(${tx.array([...ids], "UUID")}) AND NOT ended`;
		await tx`SELECT 1 FROM web_pocket_acts WHERE ${named()} ORDER BY id FOR UPDATE`;
		return tx`UPDATE web_pocket_acts SET ended=true, reply=${reply}::bigint
			WHERE ${named()} RETURNING note_id::text AS note`;
	});
	return [...new Set(rows.map((row) => row.note))];
}

/** An act without a word of its note. Its table is `a`: a bare "at" or "id" in an order would be the text selected here. */
const columns = (sql: SQL | TransactionSQL) =>
	sql`a.id::text, note_id::text AS note, kind,
		ARRAY(SELECT jsonb_object_keys(after) ORDER BY 1) AS fields, agent, cause, caller, place, surface, turn_id AS "turnId",
		to_char(a.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
		from_version AS "fromVersion", to_version AS "toVersion", settled, ended, reply::float8 AS reply`;

/** What knights did with the notes of the admitted book, as its owner sees it. */
export class ActStore {
	constructor(
		private readonly sql: SQL,
		private readonly scope: Scope,
		private readonly check: Check,
	) {}

	async page(asked: ActsAsked): Promise<PocketActsPage> {
		const { place, note, limit, after } = asked;
		const {
			sql,
			scope: { team, owner },
		} = this;
		const rows: ActRow[] =
			await sql`SELECT ${columns(sql)} FROM web_pocket_acts a
			WHERE team_id=${team} AND owner_id=${owner}
			${note === undefined ? sql`` : sql`AND note_id=${note}`}
			${place === undefined ? sql`` : place === null ? sql`AND place IS NULL` : sql`AND place=${place}`}
			${after ? sql`AND (a.at, a.id)<(${after.at}::timestamptz, ${after.id}::uuid)` : sql``}
			ORDER BY a.at DESC, a.id DESC LIMIT ${limit + 1}`;
		const acts = rows.slice(0, limit).map(actOf);
		const last = rows.length > limit ? acts.at(-1) : undefined;
		return { acts, next: last ? `${last.at}.${last.id}` : null };
	}

	async get(id: string): Promise<PocketActChange> {
		const { team, owner } = this.scope;
		const [row]: ActRow<PocketActChange>[] = await this
			.sql`SELECT ${columns(this.sql)}, before, after FROM web_pocket_acts a
			WHERE team_id=${team} AND owner_id=${owner} AND a.id=${id}`;
		if (!row) throw missing();
		return {
			...actOf(row),
			before: storedJson(row.before, "act"),
			after: storedJson(row.after, "act"),
		};
	}

	/** Keeps the person's word on some acts, all of them or none. */
	settle({ ids, as }: PocketSettleInput) {
		const { team, owner } = this.scope;
		return this.sql.begin(async (tx): Promise<Settled> => {
			const named = () =>
				tx`team_id=${team} AND owner_id=${owner} AND a.id=ANY(${tx.array(ids, "UUID")})`;
			const held =
				await tx`SELECT 1 FROM web_pocket_acts a WHERE ${named()} ORDER BY a.id FOR UPDATE`;
			if (held.length < new Set(ids).size) throw missing();
			const changed: { note: string }[] =
				await tx`UPDATE web_pocket_acts a SET settled=${as}::text
				WHERE ${named()} AND settled IS DISTINCT FROM ${as}::text ${as === null ? tx`AND settled='undone'` : tx``}
				RETURNING note_id::text AS note`;
			const acts: ActRow[] =
				await tx`SELECT ${columns(tx)} FROM web_pocket_acts a WHERE ${named()} ORDER BY a.at DESC, a.id DESC`;
			await this.check(tx);
			return {
				acts: acts.map(actOf),
				notes: [...new Set(changed.map((one) => one.note))],
			};
		});
	}
}
