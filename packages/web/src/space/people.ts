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

/** The principals a Space is shared with, the longest first. */
export async function sharedWith(
	sql: SQL | TransactionSQL,
	team: string,
	space: string,
): Promise<string[]> {
	const rows: { id: string }[] =
		await sql`SELECT person_id AS id FROM web_space_shares
		WHERE team_id = ${team} AND space_id = ${space} ORDER BY since, person_id`;
	return rows.map(({ id }) => id);
}

/** Which of these are disabled. */
export async function disabledOf(
	{ identity }: Pick<Host, "identity">,
	people: Iterable<string>,
): Promise<string[]> {
	const found = await Promise.all(
		[...people].map(async (id) =>
			(await identity.principal(id))?.disabled ? id : [],
		),
	);
	return found.flat();
}
/** The owners who share something with this person and are disabled: what they share rests meanwhile. */
export async function restingFor(
	host: Pick<OwnerAppOptions, "database" | "identity">,
	{ team, me }: { team: string; me: string },
): Promise<string[]> {
	const rows: { owner: string }[] =
		await host.database`SELECT DISTINCT owner_id AS owner FROM web_space_shares
		WHERE team_id = ${team} AND person_id = ${me}`;
	return disabledOf(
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
