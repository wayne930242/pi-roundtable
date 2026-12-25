import type { SQL, TransactionSQL } from "bun";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { missing } from "../app/task-http.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { personAccess } from "../pocket/access.ts";
import type { Check } from "../pocket/store.ts";
import type { Cloth } from "./api-types.ts";
import { isUuid } from "./input.ts";

/** What a person may do in a Space. Someone it is shared with will be one more answer here. */
export type SpaceRight = "owner";

/** A Space as the person asking may see it: there is no other way to get at one. */
export interface OpenSpace {
	id: string;
	owner: string;
	right: SpaceRight;
	name: string;
	cloth: Cloth;
	/** The live version. */
	cur: number;
	rev: number;
	archivedAt: Date | null;
}
interface Row extends Omit<OpenSpace, "right" | "rev"> {
	rev: string;
}

const columns = (sql: SQL | TransactionSQL) =>
	sql`id::text, owner_id AS owner, name, cloth, cur, rev::text, archived_at AS "archivedAt"`;

const opened = (row: Row): OpenSpace => ({
	...row,
	rev: Number(row.rev),
	right: "owner",
});

/** The Spaces of one person, whoever comes for them; with `none`, of someone who has no right to any. */
export function spacesOf(team: string, me: string, none = false) {
	return {
		team,
		me,
		/** Those on the shelf, or the archived ones. */
		async all(
			sql: SQL | TransactionSQL,
			archived: boolean,
		): Promise<OpenSpace[]> {
			if (none) return [];
			const rows: Row[] = await sql`SELECT ${columns(sql)} FROM web_spaces
				WHERE team_id = ${team} AND owner_id = ${me} AND (archived_at IS NOT NULL) = ${archived}
				ORDER BY updated_at DESC, id`;
			return rows.map(opened);
		},
		/** One Space; the same refusal for one that is not there and one that is not for this person. */
		async open(sql: SQL | TransactionSQL, id: string): Promise<OpenSpace> {
			return find(sql, id, sql``);
		},
		/** The same, with no other change of the Space until the transaction ends. */
		async lock(tx: TransactionSQL, id: string): Promise<OpenSpace> {
			return find(tx, id, tx`FOR UPDATE`);
		},
	};
	async function find(
		sql: SQL | TransactionSQL,
		id: string,
		lock: SQL.Query<unknown>,
	) {
		if (none || !isUuid(id)) throw missing();
		const [row]: Row[] = await sql`SELECT ${columns(sql)} FROM web_spaces
			WHERE team_id = ${team} AND id = ${id} AND owner_id = ${me} ${lock}`;
		if (!row) throw missing();
		return opened(row);
	}
}
/** The Spaces, and what must still hold when a change of one is kept: `check` throws to undo it. */
export type SpaceReach = ReturnType<typeof spacesOf> & { check: Check };

/**
 * One login's way to the Spaces it may see. Every request asks anew, and a write asks inside its
 * transaction, with the Space's row locked: what was taken away since stops it there.
 */
export function spaceAccess(
	host: OwnerAppOptions,
	admission: Authenticated,
	request?: Request,
) {
	const { tier } = admission.visitor;
	// A person whose tier changed asks as someone else.
	const person = personAccess(
		host,
		admission,
		request,
		(visitor) => visitor.tier === tier,
	);
	const { team, owner } = person.scope;
	return {
		...person,
		...spacesOf(team, owner, tier !== "owner"),
		/** Whether this person has Spaces of their own, and so a Builder. */
		owns: tier === "owner",
		name: admission.visitor.principal.displayName,
	};
}
export type SpaceAccess = ReturnType<typeof spaceAccess>;
