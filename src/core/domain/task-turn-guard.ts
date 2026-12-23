import { AsyncLocalStorage } from "node:async_hooks";
import type { TransactionSQL } from "bun";
import type { IdentityRef } from "../identity/principal-types.ts";
import type { ManagedOrigin } from "../plugin-api/managed-approvals.ts";
import type { TaskTurnLease } from "../plugin-api/task-conversation.ts";
import type { TurnCause } from "./turn.ts";

/** A public request id can only narrow Stop. Publication and dispatch require this private
 * reservation, issued by the original authenticated ledger view, never a copied resolver. */
export interface TaskReservation {
	readonly version: number;
	/** One queue occupant per ledger task, even when it has several conversations. */
	withinMain?<T>(run: () => Promise<T>): Promise<T>;
	/** The transport's draft checks survive the last assignment lookup and input lock. */
	readonly draft?: Pick<TaskAdmission, "recheck" | "checkSession">;
	/** A queued turn can have lost its right to start before it reaches the judge. */
	pending(): Promise<boolean>;
	publish(check: (version: number) => void): Promise<TaskTurnLease>;
	/** A synchronous decision while task, definition and exact ownership are locked. A Stop
	 * can race publication before the caller receives a handle; dispatch must present it. */
	decide(
		lease: TaskTurnLease | undefined,
		/** An admitted campaign must commit before the dispatched turn enters inference. */
		effect: (
			version: number,
			staged?: boolean,
			origin?: ManagedOrigin,
		) => boolean,
		stopper?: TaskTurnGuard,
		dispatch?: {
			turnId: string;
			speakerId?: string;
			cancelled(): boolean;
			/** Aborted on Stop and on return. Older hosts cannot attest to tool liveness. */
			signal?: AbortSignal;
		},
	): Promise<boolean>;
}

export interface TaskAdmission {
	/** No speech, reopening, new campaign or replacement of a model lease. */
	decision?: { proof: string; occurrence: string; signal: AbortSignal };
	version: number;
	resume: boolean;
	requireUnclosed?: true;
	checkSession?(tx: TransactionSQL): Promise<boolean>;
	recheck(): Promise<void>;
	veto(): boolean;
}

/**
 * Refuses a background turn that its sender took back before it was dispatched: nothing went wrong
 * and nothing ran. Told by its name, as the host may load another copy of this module.
 */
export class TurnNotStartedError extends Error {
	override name = "TurnNotStartedError";
	constructor() {
		super("the turn was taken back before it started");
	}
}

export const isTurnNotStarted = (error: unknown): boolean =>
	error instanceof Error && error.name === "TurnNotStartedError";

export interface TaskTurnGuard {
	readonly ledger: object;
	/** A private scheduled opening, not an owner's message or manual handoff. */
	readonly unattended?: boolean;
	/** How long an unattended turn may work, in ms: its schedule's own limit. */
	readonly timeLimitMs?: number;
	/** What started an unattended turn. */
	readonly cause?: TurnCause;
	readonly identity?: IdentityRef;
	reserve(
		principal: string,
		taskId: string,
		conversationId: string,
		requestId: string,
		admission?: TaskAdmission,
	): Promise<TaskReservation>;
}

// As with the history writer, a host and a plugin may load two copies in the same realm.
const key = Symbol.for("pi-roundtable.task-turn-guards.v1");
const realm: typeof globalThis & { [key]?: WeakMap<object, TaskTurnGuard> } =
	globalThis;
const guards = realm[key] ?? new WeakMap<object, TaskTurnGuard>();
if (!realm[key]) Object.defineProperty(realm, key, { value: guards });

// A resolver can wrap startRun or return a copied lease. Neither the issuing handle
// nor its reporting functions can cross into the non-ledger dispatch path.
const issuedKey = Symbol.for("pi-roundtable.task-turn-leases.v1");
const shared: typeof globalThis & {
	[issuedKey]?: { issued: WeakSet<object>; custom: AsyncLocalStorage<boolean> };
} = globalThis;
const registry = shared[issuedKey] ?? {
	issued: new WeakSet<object>(),
	custom: new AsyncLocalStorage<boolean>(),
};
if (!shared[issuedKey])
	Object.defineProperty(shared, issuedKey, { value: registry });
const { issued } = registry;

// A copied startRun must not displace the current ledger owner even provisionally.
export function customPublication<T>(start: () => Promise<T>) {
	return registry.custom.run(true, start);
}

export function inCustomPublication() {
	return registry.custom.getStore() === true;
}

export function markTaskLease(lease: TaskTurnLease) {
	issued.add(lease);
	issued.add(lease.update);
	issued.add(lease.finish);
}

export function isLedgerLease(lease: TaskTurnLease) {
	return (
		issued.has(lease) || issued.has(lease.update) || issued.has(lease.finish)
	);
}

export function bindTaskTurnGuard(manager: object, guard: TaskTurnGuard) {
	guards.set(manager, guard);
}

export function taskTurnGuard(manager: object) {
	return guards.get(manager);
}
