import type { TaskTurnLease } from "../plugin-api/task-conversation.ts";

/** A public request id can only narrow Stop. Publication and dispatch require this private
 * reservation, issued by the original authenticated ledger view, never a copied resolver. */
export interface TaskReservation {
	publish(check: (version: number) => void): Promise<TaskTurnLease>;
	/** A synchronous decision while task, definition and exact ownership are locked. A Stop
	 * can race publication before the caller receives a handle; dispatch must present it. */
	decide(
		lease: TaskTurnLease | undefined,
		effect: (version: number) => boolean,
	): Promise<boolean>;
}

export interface TaskTurnGuard {
	readonly ledger: object;
	reserve(
		principal: string,
		taskId: string,
		conversationId: string,
		requestId: string,
	): Promise<TaskReservation>;
}

// As with the history writer, a host and a plugin may load two copies in the same realm.
const key = Symbol.for("pi-roundtable.task-turn-guards.v1");
const realm: typeof globalThis & { [key]?: WeakMap<object, TaskTurnGuard> } =
	globalThis;
const guards = realm[key] ?? new WeakMap<object, TaskTurnGuard>();
if (!realm[key]) Object.defineProperty(realm, key, { value: guards });

export function bindTaskTurnGuard(manager: object, guard: TaskTurnGuard) {
	guards.set(manager, guard);
}

export function taskTurnGuard(manager: object) {
	return guards.get(manager);
}
