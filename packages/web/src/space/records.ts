import { createHash } from "node:crypto";
import type { SQL, TransactionSQL } from "bun";
import { missing } from "../app/task-http.ts";
import type { OpenSpace, SpaceAccess } from "./access.ts";
import { type NumberWords, rowOf } from "./answers.ts";
import type { RecordSaved, SpaceRecord } from "./api-types.ts";
import { whenOf } from "./clock.ts";
import type { Definitions } from "./definitions.ts";
import type { RecordAct } from "./input.ts";
import { LIMITS } from "./limits.ts";
import { SpaceError } from "./refusal.ts";
import type { Kind, SpaceDef, Vals } from "./types.ts";
import { type Given, valuesOf } from "./values.ts";

interface Stored {
	id: string;
	kind: string;
	at: Date;
	vals: Vals;
	version: number;
	by_id: string;
	by_name: string;
	gone: boolean;
}

export interface Telling {
	zone: string;
	words: NumberWords;
}

/** What a request asked, so that its id cannot stand for another one. No value of it is kept. */
const askedOf = (space: string, act: RecordAct): string =>
	createHash("sha256")
		.update(
			JSON.stringify([
				space,
				act.do,
				"kind" in act ? act.kind : act.record,
				"version" in act ? act.version : null,
				"at" in act ? (act.at ?? null) : null,
				"vals" in act
					? Object.entries(act.vals).toSorted(([a], [b]) => (a < b ? -1 : 1))
					: null,
			]),
		)
		.digest("hex");

/**
 * The only writer of records. A write locks the Space, asks the right again, does what was asked,
 * counts the Space's `rev` up and leaves a receipt, all or nothing. No record is ever deleted.
 */
export class RecordStore {
	constructor(
		private readonly sql: SQL,
		private readonly access: SpaceAccess,
		private readonly definitions: Definitions,
		private readonly telling: Telling,
	) {}

	/** Does it once. `again`: it was done before, and this is what was answered then. */
	async write(
		id: string,
		act: RecordAct,
	): Promise<{ saved: RecordSaved; again: boolean }> {
		return this.sql.begin(async (tx) => {
			const space = await this.access.lock(tx, id);
			const asked = askedOf(id, act);
			const before = await this.#receipt(tx, act.requestId, asked);
			if (!before) {
				const saved = await this.#act(tx, space, act);
				await this.#record(tx, act.requestId, asked, saved);
				await this.access.check(tx);
				return { saved, again: false };
			}
			await this.access.check(tx);
			return { saved: before, again: true };
		});
	}

	async #receipt(tx: TransactionSQL, requestId: string, asked: string) {
		const { team, me } = this.access;
		const [row]: { asked: string; result: RecordSaved }[] =
			await tx`SELECT asked, result FROM web_space_receipts
			WHERE team_id = ${team} AND person_id = ${me} AND request_id = ${requestId}`;
		if (row && row.asked !== asked) throw new SpaceError("reused");
		return row?.result;
	}

	async #record(
		tx: TransactionSQL,
		requestId: string,
		asked: string,
		saved: RecordSaved,
	) {
		const { team, me } = this.access;
		const rows =
			await tx`INSERT INTO web_space_receipts (team_id, person_id, request_id, asked, result)
			VALUES (${team}, ${me}, ${requestId}, ${asked}, ${JSON.stringify(saved)}::text::jsonb)
			ON CONFLICT DO NOTHING RETURNING 1`;
		// Another Space took the id in the meantime: this one's change goes with the transaction.
		if (!rows.length) throw new SpaceError("reused");
	}

	async #act(
		tx: TransactionSQL,
		space: OpenSpace,
		act: RecordAct,
	): Promise<RecordSaved> {
		if (act.do !== "add" && space.right !== "owner") throw missing();
		if (space.archivedAt) throw new SpaceError("archived");
		const { def } = await this.definitions.live(tx, space);
		const row =
			act.do === "add"
				? await this.#add(tx, space, def, act)
				: await this.#change(tx, space, def, act);
		const [{ rev }]: [{ rev: string }] =
			await tx`UPDATE web_spaces SET rev = rev + 1, updated_at = clock_timestamp()
			WHERE team_id = ${this.access.team} AND id = ${space.id} RETURNING rev::text`;
		return {
			record: this.#told(space, kindOf(def, row.kind), row),
			rev: Number(rev),
		};
	}

	async #add(
		tx: TransactionSQL,
		{ id, owner }: OpenSpace,
		def: SpaceDef,
		act: Extract<RecordAct, { do: "add" }>,
	): Promise<Stored> {
		const { team, me, name } = this.access;
		const vals = fitting(kindOf(def, act.kind), act.vals);
		const [{ n }]: [{ n: number }] =
			await tx`SELECT count(*)::int AS n FROM web_space_records
			WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${id}`;
		if (n >= LIMITS.records) throw new SpaceError("full");
		const [row]: Stored[] = await tx`INSERT INTO web_space_records
			(team_id, owner_id, space_id, id, kind, at, vals, by_id, by_name, via)
			VALUES (${team}, ${owner}, ${id}, ${crypto.randomUUID()}, ${act.kind},
				${act.at ? tx`${act.at}::text::timestamptz` : tx`date_trunc('milliseconds', clock_timestamp())`},
				${JSON.stringify(vals)}::text::jsonb, ${me}, ${name}, 'page')
			RETURNING ${stored(tx)}`;
		if (!row) throw missing();
		return row;
	}

	async #change(
		tx: TransactionSQL,
		space: OpenSpace,
		def: SpaceDef,
		act: Exclude<RecordAct, { do: "add" }>,
	): Promise<Stored> {
		const here = tx`team_id = ${this.access.team} AND owner_id = ${space.owner} AND space_id = ${space.id} AND id = ${act.record}`;
		const [old]: Stored[] =
			await tx`SELECT ${stored(tx)} FROM web_space_records WHERE ${here}`;
		if (!old) throw missing();
		const kind = kindOf(def, old.kind);
		if (old.version !== act.version || old.gone !== (act.do === "restore"))
			throw new SpaceError("stale", {
				current: this.#told(space, kind, old),
			});
		const vals =
			act.do === "change" ? fitting(kind, act.vals, old.vals) : old.vals;
		const at = act.do === "change" ? act.at : undefined;
		const [row]: Stored[] =
			await tx`UPDATE web_space_records SET version = version + 1,
			vals = ${JSON.stringify(vals)}::text::jsonb, at = ${at ? tx`${at}::text::timestamptz` : tx`at`},
			gone_at = ${act.do === "remove" ? tx`clock_timestamp()` : tx`NULL`}
			WHERE ${here} RETURNING ${stored(tx)}`;
		if (!row) throw missing();
		return row;
	}

	/** A record as the page gets it alone. */
	#told(space: OpenSpace, kind: Kind, row: Stored): SpaceRecord {
		const { zone, words } = this.telling;
		const at = row.at.toISOString();
		return {
			...rowOf(
				kind,
				{ from: kind.id, pick: "rows" },
				{
					id: row.id,
					at,
					when: whenOf(at, zone),
					vals: row.vals,
					version: row.version,
					...(row.by_id !== space.owner && { by: row.by_name }),
				},
				words,
			),
			kind: kind.id,
			version: row.version,
			...(row.gone && { gone: true as const }),
		};
	}
}

const stored = (tx: TransactionSQL) =>
	tx`id::text, kind, at, vals, version, by_id, by_name, gone_at IS NOT NULL AS gone`;

/** A kind the live version takes entries of. */
function kindOf(def: SpaceDef, id: string): Kind {
	const kind = def.kinds.find((kind) => kind.id === id && !kind.retired);
	if (!kind) throw new SpaceError("changed");
	return kind;
}

function fitting(kind: Kind, given: Given, before?: Vals): Vals {
	const read = valuesOf(kind, given, before);
	if (read === "changed") throw new SpaceError("changed");
	if ("fields" in read) throw new SpaceError("values", read);
	if (Buffer.byteLength(JSON.stringify(read.vals)) > LIMITS.recordBytes)
		throw new SpaceError("too_long");
	return read.vals;
}
