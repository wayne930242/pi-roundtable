import type { AgentTurnScope, ChannelKey } from "./sessions.ts";

/** What a tool of the running turn does with work that comes back to its task conversation. */
export type TaskWorkUse =
	/** Sets up a schedule or a delegated task. */
	| "start"
	/** Changes or cancels a schedule. */
	| "change"
	| "read";

/** A task as a line of a card names it, in Markdown that reads as plain text: its title, cut when it
 * is long, and the display name of its knight. */
export interface TaskName {
	title: string;
	knight: string;
}

/** Which task conversations take work that comes back to them, as the ledger knows it now. */
export interface TaskPlaces {
	/** Whether the scope is a permanent knight's in its own open and still assigned task. */
	assigned(scope: AgentTurnScope): Promise<boolean>;
	/** Why the principal's running turn there may not do it; undefined when it may. */
	refusal(
		channel: ChannelKey,
		principalId: string,
		use: TaskWorkUse,
	): Promise<string | undefined>;
	/** What to call the task to the principal whose it is; undefined for anyone else, for a task
	 * without a title, and where no turn may run now. */
	named(
		channel: ChannelKey,
		principalId: string,
	): Promise<TaskName | undefined>;
}

// As with task turn guards, the host may load a different copy of the package.
// The public ledger does not show it, and it only says whether, never starts a turn.
const key = Symbol.for("pi-roundtable.task-places.v1");
const realm: typeof globalThis & { [key]?: WeakMap<object, TaskPlaces> } =
	globalThis;
const places = realm[key] ?? new WeakMap<object, TaskPlaces>();
if (!realm[key]) Object.defineProperty(realm, key, { value: places });

export function bindTaskPlaces(ledger: object, bound: TaskPlaces) {
	places.set(ledger, bound);
}

export function taskPlaces(ledger?: object) {
	return ledger && places.get(ledger);
}
