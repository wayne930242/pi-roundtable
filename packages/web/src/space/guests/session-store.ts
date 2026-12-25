import type { SQL, TransactionSQL } from "bun";
import type { GuestSignedOut } from "../../guests/api-types.ts";
import type { GuestSeat } from "../../guests/desk.ts";
import {
	type Excluded,
	GOOGLE,
	ownerAddress,
	parseAddress,
} from "./address.ts";

/** The subject can have become an owner since sign-in, or while waiting to write. */
const notOwner = (sql: SQL | TransactionSQL) => sql`NOT EXISTS (
	SELECT 1 FROM principal_identities i JOIN principal_roles r USING(principal_id)
	WHERE i.provider=${GOOGLE} AND i.subject=g.sub AND r.role='owner')`;

/** Called with the guest row locked. A second device gets its own session. */
export async function keepSession(
	tx: TransactionSQL,
	team: string,
	guest: { id: string; address: string },
	hash: string,
	previous?: string,
) {
	if (previous)
		await tx`DELETE FROM web_space_guest_sessions WHERE team_id=${team} AND id_hash=${previous}`;
	await tx`INSERT INTO web_space_guest_sessions (team_id,guest_id,id_hash,address) VALUES (${team},${guest.id},${hash},${guest.address})`;
}
export async function signOut(sql: SQL, { team, id, hash }: GuestSeat) {
	await sql`DELETE FROM web_space_guest_sessions WHERE team_id=${team} AND guest_id=${id} AND id_hash=${hash}`;
}
export async function stillHere(
	tx: TransactionSQL,
	{ team, id, hash }: GuestSeat,
) {
	const [found] =
		await tx`SELECT 1 FROM web_space_guest_sessions s JOIN web_space_guests g
		ON g.team_id=s.team_id AND g.id=s.guest_id WHERE s.team_id=${team} AND s.guest_id=${id}
		AND s.id_hash=${hash} AND s.expires_at>clock_timestamp() AND ${notOwner(tx)} FOR SHARE OF s`;
	return !!found;
}

/** One indexed lookup. A revoked session no longer exists; only its own browser can consume the notice. */
export async function sessionOf(
	sql: SQL,
	team: string,
	hash: string,
	consume: boolean,
	excluded: Excluded & { ownerName: string },
	named: string | null = null,
): Promise<GuestSeat | GuestSignedOut> {
	// Match the page's guest in the same statement that spends the notice. Static files only peek.
	const own = sql`team_id=${team} AND id_hash=${hash} AND guest_id=coalesce(${named}::text,guest_id) AND expires_at>clock_timestamp()`;
	const notice = consume
		? sql`DELETE FROM web_space_guest_endings WHERE ${own} RETURNING guest_id`
		: sql`SELECT guest_id FROM web_space_guest_endings WHERE ${own}`;
	const [row]: {
		id: string;
		name: string;
		address: string;
		canonical: string;
		sub: string;
		expires_at: Date;
		expired: boolean;
		ended: boolean;
	}[] = await sql`
		WITH notice AS (${notice})
		SELECT g.id,g.name,s.address,g.canonical,g.sub,s.expires_at,s.expires_at<=clock_timestamp() AS expired,false AS ended
		FROM web_space_guest_sessions s JOIN web_space_guests g ON g.id=s.guest_id AND g.team_id=s.team_id
		WHERE s.id_hash=${hash} AND s.team_id=${team} AND g.bound_at IS NOT NULL AND g.ended_at IS NULL
		AND s.expires_at>clock_timestamp()-interval '168 hours' AND ${notOwner(sql)}
		UNION ALL SELECT guest_id,NULL,NULL,NULL,NULL,NULL,false,true FROM notice`;
	if (!row) return { code: "signed_out" };
	if (row.ended)
		return { code: "ended", id: row.id, ownerName: excluded.ownerName };
	if (row.expired && named !== null && named !== row.id)
		return { code: "signed_out" };
	if (row.expired) return { code: "expired" };
	const signedIn = parseAddress(row.address);
	if (
		!signedIn ||
		ownerAddress(excluded, row.canonical) ||
		ownerAddress(excluded, signedIn.canonical) ||
		excluded.ownerSubs?.includes(row.sub)
	)
		return { code: "signed_out" };
	return {
		team,
		hash,
		id: row.id,
		name: row.name,
		address: row.address,
		expiresAt: row.expires_at.toISOString(),
	};
}

/** Leave an expired session long enough to tell its browser why. */
export async function sweepGuests(sql: SQL, team: string) {
	await sql`DELETE FROM web_space_guest_endings WHERE team_id=${team} AND expires_at<=now()`;
	await sql`DELETE FROM web_space_guest_sessions WHERE team_id=${team} AND expires_at<=now()-interval '168 hours'`;
}
