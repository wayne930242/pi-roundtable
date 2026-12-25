import type { SQL, TransactionSQL } from "bun";
import { IdentityError, type Principal, SYSTEM_PRINCIPAL } from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import type { SpaceAccess } from "./access.ts";
import { isGuest } from "./guests/store.ts";
import type { SharePerson } from "./share-types.ts";

type Host = Pick<
	OwnerAppOptions,
	| "identity"
	| "nameOf"
	| "admission"
	| "surface"
	| "database"
	| "agents"
	| "spaces"
>;

/** What a person is called here. */
export const nameOf = async (
	{
		nameOf,
		identity,
		database,
		agents,
	}: Pick<Host, "nameOf" | "identity" | "database" | "agents">,
	id: string,
): Promise<string> => {
	if (isGuest(id)) {
		const team = agents.team.teamId ?? agents.team.guildId ?? "";
		const [guest] =
			await database`SELECT name FROM web_space_guests WHERE team_id=${team} AND id=${id}`;
		return guest?.name ?? "";
	}
	return nameOf?.(id) ?? (await identity.principal(id))?.displayName ?? "";
};

/** The grants in a database snapshot, longest first. Only the revocation sheet
 * also needs disabled accounts. Login checks run outside the transaction. */
export async function grantsOf(
	sql: SQL | TransactionSQL,
	team: string,
	space: string,
	purpose: "seeing" | "revoke" = "seeing",
): Promise<string[]> {
	const rows: { id: string }[] =
		await sql`SELECT person_id AS id FROM web_space_shares
		WHERE team_id = ${team} AND space_id = ${space}
		AND (${purpose === "revoke"}::boolean OR person_id LIKE 'guest:%' OR EXISTS (SELECT 1 FROM principals p WHERE p.id=person_id AND p.disabled_at IS NULL))
		ORDER BY since, person_id`;
	return rows.map(({ id }) => id);
}

/** Inputs that can put a share to rest or wake it up. Only the identity service
 * decides who signs in; these stamps invalidate a previous reading of it. */
export function readerStates(
	sql: SQL | TransactionSQL,
	team: string,
	space: string | null,
	lock = false,
): Promise<
	{
		owner: string;
		space: string;
		person: string;
		enabled: boolean;
		stamp: string;
	}[]
> {
	return sql`SELECT s.owner_id AS owner, s.space_id::text AS space, s.person_id AS person,
		p.disabled_at IS NULL AS enabled,
		jsonb_build_array(p.disabled_at, p.display_name, p.last_tier,
			${space ? sql`p.xmin::text, s.xmin::text,` : sql``}
			(SELECT jsonb_agg(i.xmin::text ORDER BY i.provider,i.subject) FROM principal_identities i WHERE i.principal_id=p.id),
			(SELECT jsonb_agg(r.xmin::text ORDER BY r.role) FROM principal_roles r WHERE r.principal_id=p.id))::text AS stamp
		FROM web_space_shares s JOIN principals p ON p.id=s.person_id
		WHERE s.team_id=${team} AND ${space ? sql`s.space_id=${space}` : sql`true`}
		ORDER BY p.id, s.space_id ${lock ? sql`FOR SHARE OF p` : sql``}`;
}

type Login = Pick<SpaceAccess, "identity" | "team" | "me">;

/** An existing reader may now be an owner. That does not take the share away. */
export async function restingShare(
	host: Host,
	{ identity }: Login,
	person: Principal | undefined,
): Promise<SharePerson["resting"]> {
	if (person?.disabled) return "disabled";
	if (
		!person ||
		!identity ||
		!(await signsIn(host, person, identity.provider, true))
	)
		return "login";
}

/** The shelf and notices count current readers. A drawing counts even resting logins. */
export async function sharedWith(
	host: Host,
	access: Login,
	grants: readonly string[],
): Promise<string[]> {
	const bound: { id: string }[] =
		host.spaces?.guests && grants.some(isGuest)
			? await host.database`SELECT id FROM web_space_guests WHERE team_id=${access.team} AND bound_at IS NOT NULL AND ended_at IS NULL`
			: [];
	const active = await Promise.all(
		grants.map(async (id) =>
			isGuest(id)
				? bound.some((one) => one.id === id)
					? [id]
					: []
				: (await restingShare(host, access, await host.identity.principal(id)))
					? []
					: [id],
		),
	);
	return active.flat();
}

/** The host lists only current, enabled owners. Keep grants while either condition lapses. */
export async function restingOwners(
	{ identity }: Pick<Host, "identity">,
	people: Iterable<string>,
): Promise<string[]> {
	const ids = [...people];
	if (!ids.length) return [];
	const active = new Set((await identity.owners()).map((one) => one.id));
	return ids.filter((id) => !active.has(id));
}
/** Owners whose shares rest for this person. */
export async function restingFor(
	host: Pick<OwnerAppOptions, "database" | "identity">,
	{ team, me }: { team: string; me: string },
): Promise<string[]> {
	const rows: { owner: string }[] =
		await host.database`SELECT DISTINCT owner_id AS owner FROM web_space_shares
		WHERE team_id = ${team} AND person_id = ${me}`;
	return restingOwners(
		host,
		rows.map(({ owner }) => owner),
	);
}

/**
 * The people an owner can share with: no owner, not disabled, and known by a login of the kind this
 * page's sign-in brings, which is the kind he is here with himself.
 */
export async function whoSignsIn(
	host: Host,
	{ identity: login, team, me }: Login,
	all?: readonly Principal[],
): Promise<{ id: string }[]> {
	const guests: { id: string }[] = host.spaces?.guests
		? await host.database`SELECT id FROM web_space_guests
		WHERE team_id=${team} AND invited_by=${me} AND ended_at IS NULL AND (bound_at IS NOT NULL OR lapses_at>clock_timestamp())`
		: [];
	if (host.admission !== "access" || !login) return guests;
	const owners = new Set((await host.identity.owners()).map(({ id }) => id));
	const people = (all ?? (await host.identity.list())).filter(
		({ id, disabled }) =>
			!disabled && !isGuest(id) && id !== SYSTEM_PRINCIPAL && !owners.has(id),
	);
	const known = await Promise.all(
		people.map(async (person) =>
			(await signsIn(host, person, login.provider)) ? person : [],
		),
	);
	return [...guests, ...known.flat()];
}

async function signsIn(
	{ identity, surface, admission }: Host,
	{ id, displayName: name }: Principal,
	provider: string,
	existing = false,
): Promise<boolean> {
	const admitted = (tier: string) =>
		tier === "owner" ? existing : admission === "access";
	for (const link of await identity.identities(id)) {
		if (link.provider !== provider) continue;
		const { subject } = link;
		const speaker = await identity.peek(
			{ provider, subject, name, surface, partial: true },
			{ conversation: `${surface}:session` },
		);
		if (speaker) return admitted(speaker.tier);
		// The rules may let him in by a role that only his sign-in itself brings.
		const known = await identity.speakerFor(id).then(
			({ tier }) => admitted(tier),
			(error: unknown) => {
				if (error instanceof IdentityError) return false;
				throw error;
			},
		);
		if (known || !existing) return known;
	}
	return false;
}
