import type { OwnerAppOptions } from "../../app/app-options.ts";
import { missing } from "../../app/task-http.ts";
import type { Authenticated } from "../../auth/authenticator.ts";
import { type SpaceAccess, spaceAccess } from "../access.ts";
import type { HeldLogin, Scope } from "./plan.ts";

/** What a row keeps of a login: what an open socket keeps, and nothing that could sign anyone in. */
export const heldOf = ({
	actor,
	session,
	expiresAt,
}: Authenticated): HeldLogin => ({
	...(actor && { actor }),
	...(session && { session }),
	...(expiresAt && { until: expiresAt.toISOString() }),
});

/**
 * The way to his Spaces of a login that a row keeps, for a run that has no request to ask. It is
 * asked whether it still stands and whether its person is still this owner. Nothing here admits
 * anyone: a login that has ended, or was never there, is refused.
 */
export async function reopened(
	host: OwnerAppOptions,
	{ team, owner }: Scope,
	login?: HeldLogin,
): Promise<SpaceAccess> {
	if (!login) throw missing();
	const { actor, session, until } = login;
	const who = await host.authenticator.recheck({ actor, session });
	if ("refusal" in who || who.visitor.principal.id !== owner) throw missing();
	const access = spaceAccess(host, {
		visitor: who.visitor,
		...(actor && { actor }),
		...(until && { expiresAt: new Date(until) }),
		// The session's own row is locked and read in each transaction that writes, so an end of it
		// need not be heard of in between.
		...(session && {
			session,
			watchSession: () => ({ veto: () => false, close: () => undefined }),
		}),
	});
	if (!access.owns || access.team !== team) {
		access.close();
		throw missing();
	}
	return access;
}
