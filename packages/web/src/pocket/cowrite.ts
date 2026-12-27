import type { Completions } from "pi-roundtable";
import { bad } from "../app/api-http.ts";
import type { Sockets } from "../app/sockets.ts";
import type { HandoffHost } from "../app/work-handoff.ts";
import type { PocketAccess } from "./access.ts";
import { Guests } from "./guests.ts";
import { input, lookInput, uuid } from "./input.ts";
import { KnightStore } from "./knight-store.ts";
import { KnightReader } from "./reader.ts";
import type { Paper, PocketStore, Scope } from "./store.ts";
import type { PocketNote } from "./types.ts";

/** What a request asks beside a note, without changing the note. */
export type BesideAction = "invite" | "dismiss" | "look" | "skip";

/** The action of a path after the note's id. */
export function besideAction(
	method: string,
	[action, , decision]: readonly string[],
): BesideAction | undefined {
	switch (`${method} ${action}`) {
		case "PUT knight":
			return "invite";
		case "DELETE knight":
			return "dismiss";
		case "POST look":
			return "look";
		case "POST suggestions":
			return decision === "skip" ? "skip" : undefined;
		default:
			return undefined;
	}
}

export interface BesideNote {
	store: PocketStore;
	access: PocketAccess;
	/** Opens this request's login again, for the runs its look leads to. */
	login(): PocketAccess;
}

const notInvited = () => bad("That knight cannot be invited.");

/** Which knight reads a note, when, and what the person declines. */
export class Cowriting {
	readonly #guests: Guests;
	readonly reader: KnightReader;

	constructor(
		private readonly app: HandoffHost,
		completions: Completions,
		sockets: Sockets,
		private readonly changed: (scope: Scope, ids: string[]) => void,
	) {
		this.#guests = new Guests(app);
		this.reader = new KnightReader(
			app.host,
			completions,
			this.#guests,
			sockets,
			changed,
		);
	}

	/** Each note's knight, whether it reads now, and what waits. A knight that was archived is not
	 * shown, nor its suggestions, until it is back; one that was deleted never is. */
	async view(access: PocketAccess, rows: readonly Paper[]) {
		const births = await this.#guests.births(
			access,
			rows.flatMap(({ guest }) => guest?.agent ?? []),
		);
		return ({
			id,
			kind,
			guest,
			suggestions,
		}: Paper): Pick<
			PocketNote,
			"knight" | "looking" | "unable" | "suggestions"
		> =>
			kind === "text" && guest && births.get(guest.agent) === guest.born
				? {
						knight: guest.agent,
						looking: this.reader.looking(access.scope, id),
						unable: this.reader.unable(access.scope, id, guest),
						suggestions,
					}
				: { knight: null, looking: false, unable: false, suggestions: [] };
	}

	/** Resolves to `stale: true` when another knight is in the way. */
	async handle(
		action: BesideAction,
		request: Request,
		{ store, access, login }: BesideNote,
		id: string,
		suggestion?: string,
	): Promise<{ stale: boolean }> {
		const { scope } = access;
		const knights = new KnightStore(
			this.app.host.database,
			scope,
			access.check,
		);
		const note = await store.get(id);
		if (note.kind === "vault")
			throw bad("A knight cannot read along with a vault note.");
		let changed = false;
		let stale = false;
		switch (action) {
			case "look": {
				const { open, page } = await lookInput(request);
				await access.recheck();
				const { archivedAt } = note;
				if (!open) this.reader.close(access, id, page);
				else if (!archivedAt) this.reader.open(access, id, login, page);
				break;
			}
			case "skip": {
				const sid = uuid(suggestion);
				await access.recheck();
				changed = await knights.skip(id, sid);
				if (changed) this.reader.wake(scope, id);
				break;
			}
			case "dismiss":
				await access.recheck();
				changed = await knights.dismiss(id);
				this.reader.leave(scope, id);
				break;
			case "invite": {
				const { agent } = await input(request, "agent");
				if (typeof agent !== "string") throw notInvited();
				await access.recheck();
				const { guest: seen } = note;
				const births = await this.#guests.births(
					access,
					seen ? [agent, seen.agent] : [agent],
				);
				const born = births.get(agent);
				if (!born) throw notInvited();
				const guest = { agent, born };
				({ changed, stale } = await knights.invite(
					id,
					guest,
					seen && births.get(seen.agent) !== seen.born ? seen : null,
					this.#guests.lock(access, guest),
				));
				if (changed) this.reader.wake(scope, id);
			}
		}
		if (changed) this.changed(scope, [id]);
		return { stale };
	}
}
