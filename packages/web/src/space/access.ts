import type { SQL, TransactionSQL } from "bun";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { missing } from "../app/task-http.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { personAccess } from "../pocket/access.ts";
import type { Check } from "../pocket/store.ts";
import type { Cloth } from "./api-types.ts";
import { isGuest } from "./guests/store.ts";
import { isUuid } from "./input.ts";
import { restingFor } from "./people.ts";

/**
 * What a person may do in a Space. `shared`: its owner lets him see every page and add an entry
 * where a form offers it, and nothing else.
 */
export type SpaceRight = "owner" | "shared";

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
type Sql = SQL | TransactionSQL;

const columns = (sql: Sql) =>
	sql`id::text, owner_id AS owner, name, cloth, cur, rev::text, archived_at AS "archivedAt"`;

/**
 * Which Spaces are looked for: his own, and those that others share with him, but for these owners,
 * who are disabled.
 */
interface Reach {
	own: boolean;
	shared: false | { resting(): readonly string[] };
}
/**
 * The `rev` this person is told. Someone it is shared with gets none, for it would tell him that
 * something changed which he does not see; his page reads one answer after the other all the same.
 */
export const revFor = ({ right, rev }: Pick<OpenSpace, "right" | "rev">) =>
	right === "owner" ? rev : 0;
/** A knight or the Builder at work for an owner comes to his own ones alone. */
const OWN: Reach = { own: true, shared: false };

/**
 * The Spaces of one person, whoever comes for them. `all`, `open` and `lock` know his own and no
 * other; what someone shares with him is found by `shared`, `see` and `enter` alone, so nothing
 * that is an owner's comes to him by the way.
 */
export function spacesOf(
	team: string,
	me: string,
	{ own, shared }: Reach = OWN,
) {
	if (own && isGuest(me)) throw missing();
	const mine = (sql: Sql) => sql`owner_id = ${me} AND ${own}::boolean`;
	// No guest is ever passed to principal or login lookup. Read the owner's live status
	// in the same snapshot as the share, including after waiting on a Space lock.
	const guestGrant = (sql: Sql) =>
		isGuest(me)
			? sql`AND EXISTS (
		SELECT 1 FROM web_space_guests g JOIN principals p ON p.id=g.invited_by
		JOIN principal_roles r ON r.principal_id=p.id AND r.role='owner'
		WHERE g.team_id=h.team_id AND g.id=h.person_id AND g.invited_by=h.owner_id
		AND g.bound_at IS NOT NULL AND g.ended_at IS NULL AND p.disabled_at IS NULL)`
			: sql``;
	const isShared = (sql: Sql) =>
		shared
			? sql`(archived_at IS NULL AND owner_id <> ALL(${sql.array([...shared.resting()], "TEXT")}) AND EXISTS (
				SELECT 1 FROM web_space_shares h WHERE h.team_id = web_spaces.team_id
				AND h.owner_id = web_spaces.owner_id AND h.space_id = web_spaces.id AND h.person_id = ${me} ${guestGrant(sql)}))`
			: sql`false`;
	const opened = (row: Row): OpenSpace => ({
		...row,
		rev: Number(row.rev),
		right: own && row.owner === me ? "owner" : "shared",
	});
	async function find(sql: Sql, id: string, which: Part, lock: Part) {
		if (!isUuid(id)) throw missing();
		const [row]: Row[] = await sql`SELECT ${columns(sql)} FROM web_spaces
			WHERE team_id = ${team} AND id = ${id} AND ${which} ${lock}`;
		if (!row) throw missing();
		return opened(row);
	}
	const see = (sql: Sql, id: string) =>
		find(sql, id, sql`(${mine(sql)} OR ${isShared(sql)})`, sql``);
	return {
		team,
		me,
		/** Those on the shelf, or the archived ones. */
		async all(sql: Sql, archived: boolean): Promise<OpenSpace[]> {
			const rows: Row[] = await sql`SELECT ${columns(sql)} FROM web_spaces
				WHERE team_id = ${team} AND ${mine(sql)} AND (archived_at IS NOT NULL) = ${archived}
				ORDER BY updated_at DESC, id`;
			return rows.map(opened);
		},
		/** Those of other people that he may see. */
		async shared(sql: Sql): Promise<OpenSpace[]> {
			const rows: Row[] = await sql`SELECT ${columns(sql)} FROM web_spaces
				WHERE team_id = ${team} AND owner_id <> ${me} AND ${isShared(sql)}
				ORDER BY updated_at DESC, id`;
			return rows.map(opened);
		},
		/** One Space; the same refusal for one that is not there and one that is not for this person. */
		async open(sql: Sql, id: string): Promise<OpenSpace> {
			return find(sql, id, mine(sql), sql``);
		},
		/** The same, with no other change of the Space until the transaction ends. */
		async lock(tx: TransactionSQL, id: string): Promise<OpenSpace> {
			return find(tx, id, mine(tx), tx`FOR UPDATE`);
		},
		/** One Space that is his or shared with him, as `right` says. */
		see,
		/** The same, locked as with `lock`. */
		async enter(tx: TransactionSQL, id: string): Promise<OpenSpace> {
			const which = tx`(${mine(tx)} OR ${isShared(tx)})`;
			const space = await find(tx, id, which, tx`FOR UPDATE`);
			// A statement that waited for the row still sees a share that was stopped meanwhile, so it
			// is asked for once more, now that nobody can stop it.
			return space.right === "owner" ? space : see(tx, id);
		},
	};
}
type Part = SQL.Query<unknown>;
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
	if (isGuest(admission.visitor.principal.id)) throw missing();
	// A person whose tier changed asks as someone else.
	const person = personAccess(
		host,
		admission,
		request,
		(visitor) => visitor.tier === tier,
	);
	const { team, owner } = person.scope;
	let resting: readonly string[] | undefined;
	const reach = {
		own: tier === "owner",
		shared: {
			resting() {
				if (!resting) throw new Error("the login was not checked yet");
				return resting;
			},
		},
	};
	const recheck = async (read?: () => Promise<unknown>) => {
		// Never inside a transaction, which has a connection of its own.
		resting = await restingFor(host, { team, me: owner });
		return read ? person.recheck(read) : person.recheck();
	};
	return {
		...person,
		recheck: recheck as typeof person.recheck,
		...spacesOf(team, owner, reach),
		/** Whether this person has Spaces of their own, and so a Builder. */
		owns: tier === "owner",
		name: admission.visitor.principal.displayName,
	};
}
export type SpaceAccess = ReturnType<typeof spaceAccess>;
/** No principal, visitor, socket or owner task context is required to read a shared Space. */
export type SpaceReader = SpaceReach & Pick<SpaceAccess, "owns" | "identity">;
