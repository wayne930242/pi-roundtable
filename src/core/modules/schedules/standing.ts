import type { StandingRecurrence } from "./recurrence.ts";

/** A task occurrence has no room, target, or caller-supplied prompt. The ledger
 * alone can spend it and return a guarded dispatch for the winning scheduler. */
export interface StandingTiming {
	nextRun: Date;
	recurrence: StandingRecurrence;
	timeZone: string;
	claim(
		next: Date | undefined,
	): Promise<((stopping: () => boolean) => Promise<void>) | undefined>;
}

type Due = (now: Date) => Promise<StandingTiming[]>;

// As with task turn guards, the host may load a different copy of the package.
// Keep the dispatch capability off the public ledger and its authenticated views.
const key = Symbol.for("pi-roundtable.standing-schedules.v1");
const realm: typeof globalThis & { [key]?: WeakMap<object, Due> } = globalThis;
const sources = realm[key] ?? new WeakMap<object, Due>();
if (!realm[key]) Object.defineProperty(realm, key, { value: sources });

export function bindStandingSchedules(ledger: object, due: Due) {
	sources.set(ledger, due);
}
export function standingSchedules(ledger?: object) {
	return ledger && sources.get(ledger);
}
