import type { OwnerAppOptions } from "../app/app-options.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { spaceAccess } from "./access.ts";
import type { SpacesFrame } from "./api-types.ts";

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
		this.#tell(people, { ids: [id] });
	}

	/** A talk with the Builder has another row, or a row another state; `made`: a new Space came of it. */
	talked(owner: string, space: string | null, made?: string): void {
		const ids = made === undefined ? [] : [made];
		this.#tell([owner], { ids, talk: [space ?? "new"] });
	}

	#tell(people: readonly string[], what: Pick<SpacesFrame, "ids" | "talk">) {
		this.sockets.each(
			(c) => people.includes(c.principal.id) && active(c),
			(c) => {
				this.#deliver(c, what).catch(() => {
					/* A login or a right that no longer stands withholds even the id. */
				});
			},
		);
	}

	async #deliver(
		c: AppSocket,
		what: Pick<SpacesFrame, "ids" | "talk">,
	): Promise<void> {
		const access = c.spaceAccess?.();
		if (!access) return;
		try {
			await access.recheck(async () => {
				for (const id of [...what.ids, ...(what.talk ?? [])])
					if (id !== "new") await access.open(this.host.database, id);
			});
			if (access.veto() || !active(c) || c.speakerId !== access.speaker) return;
			this.sockets.deliver(
				{ type: "spaces", ...what },
				{ connection: c, audience: { principal: access.me } },
			);
		} finally {
			access.close();
		}
	}
}
