import type { SQL, TransactionSQL } from "bun";
import { missing } from "../app/task-http.ts";
import { type OpenSpace, revFor, type SpaceReach } from "./access.ts";
import { type NumberWords, rowOf } from "./answers.ts";
import type { RecordSaved, SpaceRecord } from "./api-types.ts";
import { whenOf } from "./clock.ts";
import type { Definitions } from "./definitions.ts";
import type { RecordAct } from "./input.ts";
import { LIMITS } from "./limits.ts";
import { leaveReceipt, markOf, receiptOf } from "./receipts.ts";
import { SpaceError } from "./refusal.ts";
import { sharedView } from "./shared-view.ts";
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

/** Whose name stands on a new record: a person's, or a knight's. */
export interface Writer {
	id: string;
	name: string;
	via: "page" | "knight";
}

const askedOf = (space: string, act: RecordAct): string =>
	markOf(
		space,
		act.do,
		"kind" in act ? act.kind : act.record,
		"version" in act ? act.version : null,
		"at" in act ? (act.at ?? null) : null,
		"vals" in act
			? Object.entries(act.vals).toSorted(([a], [b]) => (a < b ? -1 : 1))
			: null,
	);

/**
 * The only writer of records. A write locks the Space, asks the right again, does what was asked,
 * counts the Space's `rev` up and leaves a receipt, all or nothing. No record is ever deleted.
 */
export class RecordStore {
	constructor(
		private readonly sql: SQL,
		private readonly access: SpaceReach,
		private readonly writer: Writer,
		private readonly definitions: Definitions,
		private readonly telling: Telling,
	) {}

	/** Does it once. `again`: it was done before, and this is what was answered then. */
	async write(
		id: string,
		act: RecordAct,
	): Promise<{ saved: RecordSaved; again: boolean }> {
		return this.sql.begin(async (tx) => {
			const space = await this.access.enter(tx, id);
			const asked = askedOf(id, act);
			const before = await receiptOf<RecordSaved>(
				tx,
				this.access,
				act.requestId,
				asked,
			);
			if (!before) {
				const saved = await this.#act(tx, space, act);
				await leaveReceipt(tx, this.access, act.requestId, asked, saved);
				await this.access.check(tx);
				return { saved, again: false };
			}
			if (space.right === "shared") {
				const { def } = await this.definitions.live(tx, space);
				before.record = sharedView(def).entry(
					before.record,
					this.telling.words,
				);
			}
			await this.access.check(tx);
			return { saved: before, again: true };
		});
	}

	async #act(
		tx: TransactionSQL,
		space: OpenSpace,
		act: RecordAct,
	): Promise<RecordSaved> {
		// A knight adds, and changes nothing that is there.
		if (
			act.do !== "add" &&
			(space.right !== "owner" || this.writer.via === "knight")
		)
			throw missing();
		if (space.archivedAt) throw new SpaceError("archived");
		const { def } = await this.definitions.live(tx, space);
		// Someone it is shared with adds what a form on his pages offers, and hears no more of the rest.
		const shown = space.right === "shared" ? sharedView(def) : undefined;
		if (shown && !(act.do === "add" && shown.offers.has(act.kind)))
			throw new SpaceError("changed");
		const row =
			act.do === "add"
				? await this.#add(tx, space, def, act)
				: await this.#change(tx, space, def, act);
		const [{ rev }]: [{ rev: string }] =
			await tx`UPDATE web_spaces SET rev = rev + 1, updated_at = clock_timestamp()
			WHERE team_id = ${this.access.team} AND id = ${space.id} RETURNING rev::text`;
		const record = this.#told(space, kindOf(def, row.kind), row);
		return {
			record: shown?.entry(record, this.telling.words) ?? record,
			rev: revFor({ right: space.right, rev: Number(rev) }),
		};
	}

	async #add(
		tx: TransactionSQL,
		{ id, owner, right }: OpenSpace,
		def: SpaceDef,
		act: Extract<RecordAct, { do: "add" }>,
	): Promise<Stored> {
		const { team } = this.access;
		const { id: by, name, via } = this.writer;
		const vals = fitting(kindOf(def, act.kind), act.vals);
		const { zone } = this.telling;
		// The Space is locked, so that of several at once each one counts those before it.
		const [{ n, today }]: [{ n: number; today: number }] =
			await tx`SELECT count(*)::int AS n, (count(*) FILTER (WHERE by_id = ${by} AND made_at >=
				date_trunc('day', clock_timestamp() AT TIME ZONE ${zone}) AT TIME ZONE ${zone}))::int AS today
			FROM web_space_records
			WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${id}`;
		if (n >= LIMITS.records) throw new SpaceError("full");
		if (right === "shared" && today >= LIMITS.sharedDay)
			throw new SpaceError("enough");
		const [row]: Stored[] = await tx`INSERT INTO web_space_records
			(team_id, owner_id, space_id, id, kind, at, vals, by_id, by_name, via)
			VALUES (${team}, ${owner}, ${id}, ${crypto.randomUUID()}, ${act.kind},
				${act.at ? tx`${act.at}::text::timestamptz` : tx`date_trunc('milliseconds', clock_timestamp())`},
				${JSON.stringify(vals)}::text::jsonb, ${by}, ${name}, ${via})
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
					...(row.by_id !== space.owner &&
						space.right === "owner" && { by: row.by_name }),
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
