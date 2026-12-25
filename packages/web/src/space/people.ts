import type { SQL, TransactionSQL } from "bun";
import { IdentityError, type Principal, SYSTEM_PRINCIPAL } from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import type { SpaceAccess } from "./access.ts";

type Host = Pick<
	OwnerAppOptions,
	"identity" | "nameOf" | "admission" | "surface"
>;

/** What a person is called here. */
export const nameOf = async (
	{ nameOf, identity }: Pick<Host, "nameOf" | "identity">,
	id: string,
): Promise<string> =>
	nameOf?.(id) ?? (await identity.principal(id))?.displayName ?? "";

/** The people who see it, longest first. Only the revocation sheet also lists
 * dormant grants: the owner must still be able to stop those. */
export async function sharedWith(
	sql: SQL | TransactionSQL,
	team: string,
	space: string,
	purpose: "seeing" | "revoke" = "seeing",
): Promise<string[]> {
	const rows: { id: string }[] =
		await sql`SELECT person_id AS id FROM web_space_shares
		WHERE team_id = ${team} AND space_id = ${space}
 AND (${purpose === "revoke"}::boolean OR EXISTS (SELECT 1 FROM principals p WHERE p.id=person_id AND p.disabled_at IS NULL))
 ORDER BY since, person_id`;
	return rows.map(({ id }) => id);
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
	{ identity: login }: Pick<SpaceAccess, "identity">,
): Promise<Principal[]> {
	if (host.admission !== "access" || !login) return [];
	const owners = new Set((await host.identity.owners()).map(({ id }) => id));
	const people = (await host.identity.list()).filter(
		({ id, disabled }) =>
			!disabled && id !== SYSTEM_PRINCIPAL && !owners.has(id),
	);
	const known = await Promise.all(
		people.map(async (person) =>
			(await signsIn(host, person, login.provider)) ? person : [],
		),
	);
	return known.flat();
}

async function signsIn(
	{ identity, surface }: Host,
	{ id, displayName: name }: Principal,
	provider: string,
): Promise<boolean> {
	for (const link of await identity.identities(id)) {
		if (link.provider !== provider) continue;
		const { subject } = link;
		const speaker = await identity.peek(
			{ provider, subject, name, surface, partial: true },
			{ conversation: `${surface}:session` },
		);
		if (speaker) return speaker.tier !== "owner";
		// The rules may let him in by a role that only his sign-in itself brings.
		return identity.speakerFor(id).then(
			({ tier }) => tier !== "owner",
			(error: unknown) => {
				if (error instanceof IdentityError) return false;
				throw error;
			},
		);
	}
	return false;
}
