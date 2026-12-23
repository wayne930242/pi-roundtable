import {
	type PrivateToolTurn,
	parseChannelKey,
	SYSTEM_PRINCIPAL,
	ToolRefusal,
	type TurnHandle,
	taskConversationOf,
} from "pi-roundtable";
import { HttpError } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { storedMessageId } from "../app/queued-delivery.ts";
import { teamOf } from "./access.ts";
import type { Act } from "./acts.ts";
import { errorKind } from "./error-kind.ts";
import type { Notebook } from "./notebook.ts";
import type { Check, Scope } from "./store.ts";

/** The notebook a turn reaches, and what must still hold when a call of it is kept. */
export interface Opened {
	scope: Scope;
	check: Check;
}

/** The ids of what a call makes. A call that comes again under them changes nothing twice. */
class CallIds {
	readonly note: string = crypto.randomUUID();
	readonly #acts = new Map<string, string>();

	actOf(note: string) {
		const id = this.#acts.get(note) ?? crypto.randomUUID();
		this.#acts.set(note, id);
		return id;
	}
}

/** Whom a call writes for: the id of a note it makes, and the act for a note it changes. */
export interface Hand {
	note: string;
	act(note: string): Act;
}

/** What a turn did in a notebook. */
interface Doing {
	scope: Scope;
	acts: Set<string>;
	/** The room message it ended with, null for none; there once it has ended and that is known. */
	reply?: number | null | undefined;
	/** The ids of the calls whose answer was lost, by what was asked. */
	lost: Map<string, CallIds[]>;
}

const NO_OWNER =
	"The notebook is its owner's: a turn that acts for no owner does not reach it.";
const NOT_ONE_OWNER =
	"This turn names no person, and the host does not have just one owner, so it reaches nobody's notebook. Ask an owner to do it in a message of their own.";

/** Whose notebook a turn reaches, and the record of what it does there. No tool names an owner itself. */
export class TurnBook {
	readonly #turns = new WeakMap<TurnHandle, Doing>();

	constructor(
		private readonly host: Pick<
			OwnerAppOptions,
			"agents" | "identity" | "logger" | "surface" | "taskLedger"
		>,
		private readonly notebook: Pick<Notebook, "ended">,
	) {}

	/**
	 * The notebook of the person the turn acts for. A tool calls it before it checks what it was
	 * asked, for only then does a turn of the host itself read why it was refused.
	 */
	async open(turn: PrivateToolTurn): Promise<Opened> {
		const owner = await this.#ownerOf(turn);
		const team = teamOf(this.host);
		if (!team)
			throw new ToolRefusal("The notebook is not served on this host.");
		return {
			scope: { team, owner },
			check: async (tx) => {
				// It locks the role until the commit; a ledger without it leaves the cached tier to go by.
				const canManage = this.host.taskLedger?.entryHooks?.canManage;
				const owns = canManage
					? await canManage(tx, owner)
					: (await this.host.identity.tierOf(owner)) === "owner";
				if (!owns) throw new ToolRefusal(NO_OWNER);
				// The last thing before the change is kept, so Stop pressed until then leaves nothing.
				if (turn.signal?.aborted)
					throw new ToolRefusal("The turn was stopped. Nothing was changed.");
			},
		};
	}

	/** Whom the turn acts for. Before any refusal it lets the host's own turn read what the call comes to. */
	async #ownerOf(turn: PrivateToolTurn) {
		const { speaker } = turn;
		if (speaker?.principalId !== SYSTEM_PRINCIPAL) {
			if (speaker?.tier !== "owner") throw new ToolRefusal(NO_OWNER);
			return speaker.principalId;
		}
		// The host's own turn, such as a Webhook post's, says of no one that it is theirs.
		const keepForHost = () =>
			turn.keepPrivate(SYSTEM_PRINCIPAL, { host: true });
		if (speaker.tier !== "owner") {
			keepForHost();
			throw new ToolRefusal(NO_OWNER);
		}
		const owners = await this.host.identity.owners().catch((error: unknown) => {
			keepForHost();
			throw error;
		});
		const [owner, ...others] = owners.filter((one) => !one.disabled);
		if (!owner || others.length) {
			keepForHost();
			throw new ToolRefusal(NOT_ONE_OWNER);
		}
		// Another owner may come later: from then on no turn of the host reads this one's notes.
		turn.keepPrivate(owner.id, { host: "sole-owner" });
		return owner.id;
	}

	/**
	 * Runs a call that writes. `asked` is the call in full: when its answer is lost, the same call of
	 * the same turn runs under the same ids, so what was kept is not made twice.
	 */
	async write<T>(
		turn: PrivateToolTurn,
		asked: string,
		run: (opened: Opened, hand: Hand) => Promise<T>,
	): Promise<T> {
		const opened = await this.open(turn);
		const agent = turn.agent?.name;
		if (!agent)
			throw new ToolRefusal("Only a knight writes in the notebook for a turn.");
		const doing = this.#doing(turn.handle, opened.scope);
		const ids = doing.lost.get(asked)?.pop() ?? new CallIds();
		const cause = turn.handle?.cause;
		const by = {
			agent,
			cause: cause?.kind ?? null,
			caller: cause?.name || null,
			...this.#whereOf(turn),
		};
		try {
			return await run(opened, {
				note: ids.note,
				act: (note) => {
					const id = ids.actOf(note);
					doing.acts.add(id);
					return { id, ...by };
				},
			});
		} catch (error) {
			if (!isRefusal(error))
				doing.lost.set(asked, [...(doing.lost.get(asked) ?? []), ids]);
			throw error;
		} finally {
			// A stopped turn can end while its call is still being kept.
			await this.#keepEnd(doing);
		}
	}

	/** The conversation the turn runs in, where the web shows it, and else what surface that is on. */
	#whereOf({
		channel,
		handle,
	}: PrivateToolTurn): Pick<Act, "place" | "surface" | "turnId"> {
		if (taskConversationOf(channel) !== undefined)
			return {
				place: channel,
				...(handle?.turnId && { turnId: handle.turnId }),
			};
		const { surface } = parseChannelKey(channel);
		return surface === this.host.surface
			? { place: channel }
			: { place: null, surface };
	}

	#doing(handle: TurnHandle | undefined, scope: Scope): Doing {
		const found = handle && this.#turns.get(handle);
		if (found) return found;
		const doing: Doing = { scope, acts: new Set(), lost: new Map() };
		if (!handle) return doing;
		this.#turns.set(handle, doing);
		handle.onEnd(({ reply }) => {
			doing.reply = typeof reply === "string" ? storedMessageId(reply) : reply;
			return this.#keepEnd(doing);
		});
		return doing;
	}

	async #keepEnd({ scope, acts, reply }: Doing) {
		if (reply === undefined || !acts.size) return;
		try {
			await this.notebook.ended(scope, [...acts], reply);
		} catch (error) {
			this.host.logger.warn(errorKind(error), "a turn's end was not kept");
		}
	}
}

/** Whether an error says that nothing was changed; after any other a change may have been kept. */
export const isRefusal = (error: unknown) =>
	error instanceof ToolRefusal || error instanceof HttpError;
