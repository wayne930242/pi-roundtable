import type { SQL } from "bun";
import { missing } from "../../app/task-http.ts";
import type { SpaceGuestOptions } from "../../guests/options.ts";
import { json } from "../../http.ts";
import type { SpaceAccess } from "../access.ts";
import type { Cloth } from "../api-types.ts";
import { isUuid, read, requestId } from "../input.ts";
import { LIMITS } from "../limits.ts";
import type { OwnerDesk } from "../owner-routes.ts";
import { SpaceError } from "../refusal.ts";
import type {
	GuestInvitation,
	GuestInvited,
	SharesView,
} from "../share-types.ts";
import { Invitations, isGuest } from "./store.ts";

interface Invited {
	id: string;
	name: string | null;
	address: string;
	invited_at: Date;
	lapses_at: Date;
	bound_at: Date | null;
	lapsed: boolean;
	spaces: { id: string; name: string; cloth: Cloth }[];
}

/** An owner sees only invitations made by that owner. The cap is on the team. */
export async function guestList(
	sql: SQL,
	{ team, me }: Pick<SpaceAccess, "team" | "me">,
	config: SpaceGuestOptions,
	space: string,
) {
	const link = `https://${config.hostname}/?openExternalBrowser=1`;
	const rows: Invited[] =
		await sql`SELECT g.id,g.address,g.name,g.invited_at,g.lapses_at,g.bound_at,
		g.lapses_at<=clock_timestamp() AS lapsed, coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'cloth',s.cloth) ORDER BY s.name,s.id)
		FROM web_space_shares h JOIN web_spaces s ON s.team_id=h.team_id AND s.id=h.space_id
		WHERE h.team_id=g.team_id AND h.owner_id=g.invited_by AND h.person_id=g.id), '[]'::jsonb) AS spaces
		FROM web_space_guests g WHERE g.team_id=${team} AND g.invited_by=${me} AND g.ended_at IS NULL
		ORDER BY g.invited_at,g.id`;
	const people = rows.map((row): GuestInvited["person"] => {
		const shared = row.spaces.some((one) => one.id === space);
		const guest: GuestInvitation = {
			address: row.address,
			link,
			shared,
			spaces: row.spaces.map((one) => one.name),
			cloths: row.spaces.map((one) => one.cloth),
			state: row.bound_at ? "active" : row.lapsed ? "lapsed" : "waiting",
			invitedAt: row.invited_at.toISOString(),
			lapsesAt: row.lapses_at.toISOString(),
			...(row.bound_at && { boundAt: row.bound_at.toISOString() }),
		};
		return {
			id: row.id,
			name: row.name ?? row.address,
			guest,
			...(shared && row.bound_at && { sees: true as const }),
		};
	});
	const [{ count }]: [{ count: number }] =
		await sql`SELECT count(*)::int AS count FROM web_space_guests WHERE team_id=${team} AND ended_at IS NULL`;
	return {
		people,
		guests: { link, limit: LIMITS.guests, count },
	} satisfies SharesView;
}

export async function guestRoute(
	{ host, sync }: OwnerDesk,
	request: Request,
	parts: readonly (string | undefined)[],
	access: SpaceAccess,
) {
	const config = host.spaces?.guests;
	const [id, other] = parts;
	if (!config || !access.owns || parts.length !== 2) throw missing();
	const store = new Invitations(host.database, access, config);
	if (
		request.method === "DELETE" &&
		id === "guests" &&
		other &&
		isGuest(other) &&
		isUuid(other.slice(6))
	) {
		const action = requestId((await read(request, "requestId")).requestId);
		await access.recheck();
		for (const { space, owner } of await store.end(other, action))
			sync.talked(owner, space, space);
		return json({ ended: true });
	}
	if (request.method !== "POST" || !isUuid(id) || other !== "guests")
		throw missing();
	await access.open(host.database, id);
	const body = await read(request, "requestId", "address");
	await access.recheck();
	const made = await store.invite(id, body.address, requestId(body.requestId));
	for (const { space, owner } of made.changed) sync.talked(owner, space, space);
	const list = await guestList(host.database, access, config, id);
	const person = list.people.find((one) => one.id === made.id);
	if (!person) throw new SpaceError("gone");
	return json({ person } satisfies GuestInvited);
}
