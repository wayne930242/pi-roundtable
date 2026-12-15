import type { TransactionSQL } from "bun";
import type { IdentityRef } from "./principal-types.ts";

/** A cached authorization can go stale while a writer waits. Use its transaction, not
 * another pool connection, and hold the facts establishing owner access until commit. */
export async function lockOwner(
	tx: TransactionSQL,
	principal: string,
	identity?: IdentityRef,
) {
	const [owner] =
		await tx`SELECT 1 FROM principals p JOIN principal_roles r ON r.principal_id = p.id
		WHERE p.id = ${principal} AND p.disabled_at IS NULL AND r.role = 'owner' FOR SHARE OF p, r`;
	if (!owner || !identity) return !!owner;
	const [linked] =
		await tx`SELECT 1 FROM principal_identities WHERE principal_id = ${principal}
		AND provider = ${identity.provider} AND subject = ${identity.subject} FOR SHARE`;
	return !!linked;
}
