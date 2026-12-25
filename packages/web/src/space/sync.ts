import type { OwnerAppOptions } from "../app/app-options.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { teamOf } from "../pocket/access.ts";
import { errorKind } from "../pocket/error-kind.ts";
import { spaceAccess } from "./access.ts";
import type { SpacesFrame } from "./api-types.ts";
import { disabledOf, sharedWith } from "./people.ts";

type Told = Pick<SpacesFrame, "ids" | "talk">;

const active = (c: AppSocket) =>
	!!c.spaceAccess &&
	!!c.started &&
	!c.gated &&
	!c.relinked &&
	!c.taskStatus?.stopped();

/** Tells the pages that asked for it which Spaces to read again. Nothing of a Space but its id goes on the socket. */
export class SpaceSync {
	/** The owners who were disabled when it was last looked. */
	#resting: ReadonlySet<string> = new Set();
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

	/** Tells these principals and everyone the Space is shared with. */
	changed(people: readonly string[], id: string): void {
		this.#tell(people, { ids: [id] });
		this.#others(people, id);
	}

	/** Tells those who saw it until now, so that their pages ask again and hear that it is over. */
	stopped(people: readonly string[], id: string): void {
		this.#tell(people, { ids: [id] }, true);
	}

	/**
	 * Tells those an owner shares with when he is disabled, and when he is enabled again: what he
	 * shares rests meanwhile, and whoever disables him does not tell this host.
	 */
	async rests(team: string): Promise<void> {
		const shares: { owner: string; space: string; person: string }[] =
			await this.host
				.database`SELECT owner_id AS owner, space_id::text AS space, person_id AS person
			FROM web_space_shares WHERE team_id = ${team}`;
		const owners = new Set(shares.map(({ owner }) => owner));
		const resting = new Set(await disabledOf(this.host, owners));
		const before = this.#resting;
		this.#resting = resting;
		for (const { owner, space, person } of shares)
			if (resting.has(owner) !== before.has(owner))
				this.stopped([person], space);
	}

	/** A talk with the Builder has another row, or a row another state; `made`: a new version came of it. */
	talked(owner: string, space: string | null, made?: string): void {
		const ids = made === undefined ? [] : [made];
		this.#tell([owner], { ids, talk: [space ?? "new"] });
		// The talk is its owner's alone.
		if (made !== undefined) this.#others([owner], made);
	}

	#others(told: readonly string[], id: string): void {
		const { database, logger } = this.host;
		sharedWith(database, teamOf(this.host) ?? "", id)
			.then((people) =>
				this.#tell(
					people.filter((one) => !told.includes(one)),
					{ ids: [id] },
				),
			)
			.catch((error: unknown) =>
				logger.warn(
					{ ...errorKind(error), space: id },
					"those a Space is shared with were not told",
				),
			);
	}

	#tell(people: readonly string[], what: Told, over = false) {
		if (!people.length) return;
		this.sockets.each(
			(c) => people.includes(c.principal.id) && active(c),
			(c) => {
				this.#deliver(c, what, over).catch(() => {
					/* A login or a right that no longer stands withholds even the id. */
				});
			},
		);
	}

	/** `over`: he saw it until now, so its id is no news to him; his login has to stand all the same. */
	async #deliver(c: AppSocket, what: Told, over: boolean): Promise<void> {
		const access = c.spaceAccess?.();
		if (!access) return;
		try {
			await access.recheck(async () => {
				const { database } = this.host;
				if (over) return;
				for (const id of what.ids) await access.see(database, id);
				for (const id of what.talk ?? [])
					if (id !== "new") await access.open(database, id);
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
