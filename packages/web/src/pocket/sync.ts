import type { OwnerAppOptions } from "../app/app-options.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { pocketAccess, teamOf } from "./access.ts";
import { errorKind } from "./error-kind.ts";
import type { Scope } from "./store.ts";

interface Revision {
	owner: string;
	note: string;
	request: string;
	initial: number;
	version: number;
}

export function active(c: AppSocket) {
	return (
		!!c.pocketAccess &&
		!!c.started &&
		c.tier === "owner" &&
		!c.gated &&
		!c.relinked &&
		!c.taskStatus?.stopped()
	);
}

/** A book's onStatusChange covers session cards, not all edits (including
 * progress and archives before a first turn). Watch just the revision numbers
 * of linked tasks for connected owners. No task data goes on the socket. */
export class PocketSync {
	#timer?: ReturnType<typeof setInterval>;
	#busy = false;
	#versions = new Map<string, number>();
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly sockets: Sockets,
	) {}

	login(request: Request, admission: Authenticated) {
		// Session logins recheck the original session, not a new cookie. A proxy can
		// revoke its assertion independently of changes to the principal or tier.
		const assertion =
			this.host.authMode === "verifier"
				? new Request(request.url, { headers: request.headers })
				: undefined;
		return () => pocketAccess(this.host, admission, assertion);
	}

	start() {
		this.#timer = setInterval(() => {
			if (this.#busy) return;
			this.#busy = true;
			this.#refresh()
				.catch((error: unknown) =>
					this.host.logger.warn(
						errorKind(error),
						"pocket revision lookup failed",
					),
				)
				.finally(() => {
					this.#busy = false;
				});
		}, 1000);
	}

	stop() {
		clearInterval(this.#timer);
		this.#timer = undefined;
	}

	async #refresh() {
		const team = teamOf(this.host);
		const owners = new Set<string>();
		this.sockets.each(active, (c) => owners.add(c.principal.id));
		if (!team || !owners.size) {
			this.#versions.clear();
			return;
		}
		const sql = this.host.database;
		const rows: Revision[] =
			await sql`SELECT l.owner_id AS owner, l.request_id::text AS request, l.note_id::text AS note,
			l.task_version AS initial, coalesce(t.version,0) AS version
			FROM web_pocket_links l LEFT JOIN ledger_tasks t ON t.team_id=l.team_id AND t.owner_id=l.owner_id AND t.id=l.task_id
			WHERE l.team_id=${team} AND l.owner_id=ANY(${sql.array([...owners], "TEXT")})`;
		if (!this.#timer) return;
		const current = new Map<string, number>();
		const changed = new Map<string, Set<string>>();
		for (const { owner, note, request, initial, version } of rows) {
			const key = JSON.stringify([team, owner, request]);
			current.set(key, version);
			if ((this.#versions.get(key) ?? initial) === version) continue;
			const ids = changed.get(owner) ?? new Set<string>();
			ids.add(note);
			changed.set(owner, ids);
		}
		this.#versions = current;
		for (const [owner, ids] of changed) this.changed({ team, owner }, [...ids]);
	}

	/** `acts`: what changed is also what knights did with the notes, or the person's word on it. */
	changed(scope: Scope, ids: string[], acts = false, uses = false) {
		this.sockets.each(
			(c) => c.principal.id === scope.owner && active(c),
			(c) => {
				this.#deliver(c, scope, ids, acts, uses).catch(() => {
					/* A failed login or gate check withholds even the IDs. */
				});
			},
		);
	}

	async #deliver(
		c: AppSocket,
		{ owner, team }: Scope,
		ids: string[],
		acts: boolean,
		uses: boolean,
	) {
		const access = c.pocketAccess?.();
		if (!access) return;
		try {
			await access.recheck();
			if (
				team !== access.scope.team ||
				access.veto() ||
				!active(c) ||
				owner !== access.scope.owner ||
				c.speakerId !== access.speaker
			)
				return;
			for (let at = 0; at < ids.length; at += 500)
				this.sockets.deliver(
					{
						type: "pocket",
						ids: ids.slice(at, at + 500),
						...(acts && { acts }),
						...(uses && { uses }),
					},
					{ connection: c, audience: { principal: owner } },
				);
		} finally {
			access.close();
		}
	}
}
