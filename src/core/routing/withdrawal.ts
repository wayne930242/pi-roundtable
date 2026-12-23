/** Why the run may no longer start, in words a status can carry; undefined while it may. */
type Check = () => Promise<string | undefined>;

/**
 * The due schedules, and the turns made of them, that their owner can still take back while the run
 * waits. Core-internal, by identity like the host's own turns: a plugin's turn has no check, and a
 * check can only stop a run.
 */
const checks = new WeakMap<object, Check>();

export function watchWithdrawal(schedule: object, check: Check): void {
	checks.set(schedule, check);
}

/** The copy or the turn made of `from` is taken back with it. */
export function keepWithdrawal<T extends object>(from: object, to: T): T {
	const check = checks.get(from);
	if (check) checks.set(to, check);
	return to;
}

/** Asked when a wait ends, as late before the dispatch as can be. */
export async function withdrawn(turn: object): Promise<string | undefined> {
	return checks.get(turn)?.();
}
