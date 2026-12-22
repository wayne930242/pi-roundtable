import type { OwnerAppOptions } from "../app/app-options.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { pocketAccess, teamOf } from "./access.ts";
import type { Scope } from "./store.ts";

interface Revision {
	owner: string;
	note: string;
	request: string;
	initial: number;
	version: number;
}

function active(c: AppSocket) {
	return (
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

	start() {
		this.#timer = setInterval(() => {
			if (this.#busy) return;
			this.#busy = true;
			this.#refresh()
				.catch(() => this.host.logger.warn("pocket revision lookup failed"))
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

	changed(scope: Scope, ids: string[]) {
		this.sockets.each(
			(c) => c.principal.id === scope.owner && active(c),
			(c) => {
				this.#deliver(c, scope, ids).catch(() => {
					/* A failed login or gate check withholds even the IDs. */
				});
			},
		);
	}

	async #deliver(c: AppSocket, { owner, team }: Scope, ids: string[]) {
		const admission: Authenticated = {
			visitor: {
				principal: {
					id: owner,
					displayName: c.principal.name,
					disabled: false,
				},
				roles: c.roles,
				speakerId: c.speakerId,
				tier: c.tier,
			},
			...(c.actor && { actor: c.actor }),
			...(c.session && { session: c.session }),
			...(c.expiresAt && { expiresAt: c.expiresAt }),
			...(c.watchSession && { watchSession: c.watchSession }),
		};
		const access = pocketAccess(this.host, admission);
		try {
			await access.recheck();
			if (
				team !== access.scope.team ||
				access.veto() ||
				!active(c) ||
				c.speakerId !== admission.visitor.speakerId
			)
				return;
			for (let at = 0; at < ids.length; at += 500)
				this.sockets.deliver(
					{ type: "pocket", ids: ids.slice(at, at + 500) },
					{ connection: c, audience: { principal: owner } },
				);
		} finally {
			access.close();
		}
	}
}
