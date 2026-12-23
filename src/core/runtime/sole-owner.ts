import type { IdentityService } from "../identity/identity-service.ts";
import type { Logger } from "../kernel/log.ts";

/**
 * The host's one owner by the roles as they are now, undefined with none or several. Undefined too
 * when they cannot be read, so what only a host of one owner may show stays hidden; never rejects.
 */
export async function soleOwner(
	identity: Pick<IdentityService, "owners"> | undefined,
	logger: Pick<Logger, "warn">,
): Promise<string | undefined> {
	try {
		const owners = (await identity?.owners()) ?? [];
		const [owner, ...others] = owners.filter((one) => !one.disabled);
		return others.length > 0 ? undefined : owner?.id;
	} catch (error) {
		logger.warn(
			{ err: error },
			"the host's owners could not be read; the host's turn goes on without what it may read for one owner alone",
		);
		return undefined;
	}
}
