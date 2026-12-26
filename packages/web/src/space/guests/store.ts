import type { SQL, TransactionSQL } from "bun";
import type { SpaceAccess } from "../access.ts";
import { LIMITS } from "../limits.ts";
import { leaveReceipt, markOf, receiptOf } from "../receipts.ts";
import { badRequest, SpaceError } from "../refusal.ts";
import {
	account,
	type Excluded,
	GOOGLE,
	ownerAddress,
	parseAddress,
} from "./address.ts";

export const isGuest = (id: string) => id.startsWith("guest:");

/** Take this after the Space and before inserting a share or committing an entry. */
export async function lockGuest(
	tx: TransactionSQL,
	team: string,
	id: string,
	purpose: "active" | { owner: string },
) {
	const allowed =
		purpose === "active"
			? tx`bound_at IS NOT NULL`
			: tx`invited_by=${purpose.owner} AND (bound_at IS NOT NULL OR lapses_at>clock_timestamp())`;
	const [found] =
		await tx`SELECT 1 FROM web_space_guests WHERE team_id=${team} AND id=${id}
		AND ended_at IS NULL AND ${allowed} FOR SHARE`;
	return !!found;
}

/** Serializes two new invitations at the cap, and two bindings before either has a row for the subject. */
const lockList = async (tx: TransactionSQL, team: string) => {
	await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`space-guests:${team}`}, 0))`;
};

interface Grant {
	owner: string;
	space: string;
}
/** Guest already locked. No lock of a Space here: a writer might be holding it while waiting for us. */
async function retire(
	tx: TransactionSQL,
	team: string,
	id: string,
): Promise<Grant[]> {
	await tx`UPDATE web_space_guests SET ended_at=clock_timestamp() WHERE team_id=${team} AND id=${id}`;
	await tx`WITH ended AS (DELETE FROM web_space_guest_sessions WHERE team_id=${team} AND guest_id=${id}
		RETURNING team_id,guest_id,id_hash,expires_at)
		INSERT INTO web_space_guest_endings (team_id,guest_id,id_hash,expires_at)
		SELECT team_id,guest_id,id_hash,expires_at + interval '168 hours' FROM ended
		WHERE expires_at + interval '168 hours' > clock_timestamp()`;
	return tx`DELETE FROM web_space_shares WHERE team_id=${team} AND person_id=${id}
		RETURNING owner_id AS owner,space_id::text AS space`;
}

export class Invitations {
	constructor(
		private readonly sql: SQL,
		private readonly access: SpaceAccess,
		private readonly excluded: Excluded,
	) {}

	async invite(space: string, value: unknown, request: string) {
		const parsed = parseAddress(value);
		if (!parsed) throw badRequest();
		const { address, canonical } = parsed;
		if (ownerAddress(this.excluded, canonical)) throw new SpaceError("gone");
		const { team, me } = this.access;
		const asked = markOf(space, "invite", address);
		return this.sql.begin(async (tx) => {
			await lockList(tx, team);
			const current = await this.access.lock(tx, space);
			const before = await receiptOf<{ id: string }>(
				tx,
				this.access,
				request,
				asked,
			);
			if (before) return { id: before.id, changed: [] as Grant[] };
			if (current.archivedAt) throw new SpaceError("archived");
			const [old]: { id: string; owner: string; lapsed: boolean }[] =
				await tx`SELECT id,invited_by AS owner,
				bound_at IS NULL AND lapses_at<=clock_timestamp() AS lapsed FROM web_space_guests
				WHERE team_id=${team} AND canonical=${canonical} AND ended_at IS NULL FOR UPDATE`;
			if (old && old.owner !== me) throw new SpaceError("gone");
			const changed = old?.lapsed ? await retire(tx, team, old.id) : [];
			let id = old?.lapsed ? undefined : old?.id;
			if (!id) {
				const [{ n }]: [{ n: number }] =
					await tx`SELECT count(*)::int AS n FROM web_space_guests
					WHERE team_id=${team} AND ended_at IS NULL`;
				if (n >= LIMITS.guests) throw new SpaceError("full");
				id = `guest:${crypto.randomUUID()}`;
				await tx`INSERT INTO web_space_guests(team_id,id,address,canonical,invited_by)
					VALUES(${team},${id},${address},${canonical},${me})`;
			}
			await tx`INSERT INTO web_space_shares(team_id,owner_id,space_id,person_id)
				VALUES(${team},${me},${space},${id}) ON CONFLICT DO NOTHING`;
			await tx`UPDATE web_spaces SET rev=rev+1 WHERE team_id=${team} AND id=${space}`;
			await leaveReceipt(tx, this.access, request, asked, { id });
			await this.access.check(tx);
			return { id, changed: [...changed, { space, owner: me }] };
		});
	}

	async end(id: string, request: string) {
		const { team, me } = this.access;
		const asked = markOf("end", id);
		return this.sql.begin(async (tx) => {
			const [guest] =
				await tx`SELECT ended_at FROM web_space_guests WHERE team_id=${team}
				AND id=${id} AND invited_by=${me} FOR UPDATE`;
			if (await receiptOf(tx, this.access, request, asked))
				return [] as Grant[];
			if (!guest || guest.ended_at) throw new SpaceError("gone");
			const changed = await retire(tx, team, id);
			await leaveReceipt(tx, this.access, request, asked, {});
			await this.access.check(tx);
			return changed;
		});
	}
}

interface Match {
	id: string;
	owner: string;
	bound: boolean;
	name: string | null;
}
/** Lock space rows in id order before moving grants. An archived grant is only a note and never moves. */
async function lockSpaces(tx: TransactionSQL, team: string, waiting: string) {
	const rows: { id: string }[] =
		await tx`SELECT s.id::text FROM web_spaces s JOIN web_space_shares h
		ON h.team_id=s.team_id AND h.space_id=s.id WHERE h.team_id=${team} AND h.person_id=${waiting}
		AND s.archived_at IS NULL ORDER BY s.id FOR UPDATE OF s`;
	return new Set(rows.map((row) => row.id));
}

/** Only after the provider verified the token. The caller makes the session in this transaction. */
export async function bindGuest(
	tx: TransactionSQL,
	team: string,
	excluded: Excluded,
	claims: Readonly<Record<string, unknown>>,
) {
	const who = account(excluded, claims);
	if (!who) return;
	const { canonical, sub, proven, address } = who;
	const linkedOwner = async () => {
		const [owner] =
			await tx`SELECT 1 FROM principal_identities i JOIN principal_roles r USING(principal_id)
		WHERE i.provider=${GOOGLE} AND i.subject=${sub} AND r.role='owner'`;
		return !!owner;
	};
	if (await linkedOwner()) return;
	await lockList(tx, team);
	const find = async (
		lock: boolean,
	): Promise<
		Match[]
	> => tx`SELECT id,invited_by AS owner,sub IS NOT NULL AS bound,name
		FROM web_space_guests WHERE team_id=${team} AND ended_at IS NULL AND (sub=${sub} OR
		(sub IS NULL AND ${proven}::boolean AND canonical=${canonical} AND lapses_at>clock_timestamp()))
		ORDER BY id ${lock ? tx`FOR UPDATE` : tx``}`;
	const candidates = await find(false);
	const next = candidates.find((row) => !row.bound);
	const locked =
		next && candidates.length === 2
			? await lockSpaces(tx, team, next.id)
			: undefined;
	const rows = await find(true);
	const bound = rows.find((row) => row.bound);
	const waiting = rows.find((row) => !row.bound);
	const guest = bound ?? waiting;
	if (!guest || (await linkedOwner())) return;
	if (bound && waiting && bound.owner === waiting.owner) {
		const grants: Grant[] =
			await tx`SELECT owner_id AS owner,space_id::text AS space FROM web_space_shares
			WHERE team_id=${team} AND person_id=${waiting.id}`;
		// A new Space could have been shared while the locks were being taken. Roll back, never
		// take a late Space lock behind a guest lock or silently drop the new grant.
		for (const { owner, space } of grants) {
			if (!locked?.has(space)) throw new SpaceError("changed");
			await tx`INSERT INTO web_space_shares(team_id,owner_id,space_id,person_id)
				VALUES(${team},${owner},${space},${guest.id}) ON CONFLICT DO NOTHING`;
		}
		await retire(tx, team, waiting.id);
	}
	const name = who.name || guest.name || "Guest";
	const [updated] =
		await tx`UPDATE web_space_guests SET sub=${sub},name=${name},bound_at=coalesce(bound_at,clock_timestamp())
		WHERE team_id=${team} AND id=${guest.id} AND ended_at IS NULL AND (bound_at IS NOT NULL OR lapses_at>clock_timestamp()) RETURNING 1`;
	if (!updated) return;
	const changed: Grant[] =
		bound && !waiting && name === guest.name
			? []
			: await tx`SELECT owner_id AS owner,space_id::text AS space FROM web_space_shares
		WHERE team_id=${team} AND person_id=${guest.id}`;
	return { id: guest.id, name, address, changed };
}
