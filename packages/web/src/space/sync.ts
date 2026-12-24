import type { OwnerAppOptions } from "../app/app-options.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { spaceAccess } from "./access.ts";

const active = (c: AppSocket) =>
	!!c.spaceAccess &&
	!!c.started &&
	!c.gated &&
	!c.relinked &&
	!c.taskStatus?.stopped();

/** Tells the pages that asked for it which Spaces to read again. Nothing of a Space but its id goes on the socket. */
export class SpaceSync {
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly sockets: Sockets,
	) {}

	/** The login of a page that opens a socket, to be checked again before each frame. */
	login(request: Request, admission: Authenticated) {
		// A proxy can revoke its assertion apart from any change of the person or their tier.
		const assertion =
			this.host.authMode === "verifier"
				? new Request(request.url, { headers: request.headers })
				: undefined;
		return () => spaceAccess(this.host, admission, assertion);
	}

	/** `people`: the principals who see it. */
	changed(people: readonly string[], id: string): void {
		this.sockets.each(
			(c) => people.includes(c.principal.id) && active(c),
			(c) => {
				this.#deliver(c, id).catch(() => {
					/* A login or a right that no longer stands withholds even the id. */
				});
			},
		);
	}

	async #deliver(c: AppSocket, id: string): Promise<void> {
		const access = c.spaceAccess?.();
		if (!access) return;
		try {
			await access.recheck(() => access.open(this.host.database, id));
			if (access.veto() || !active(c) || c.speakerId !== access.speaker) return;
			this.sockets.deliver(
				{ type: "spaces", ids: [id] },
				{ connection: c, audience: { principal: access.me } },
			);
		} finally {
			access.close();
		}
	}
}
