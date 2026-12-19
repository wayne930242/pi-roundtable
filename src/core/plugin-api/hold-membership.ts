import type { HoldCheck, HoldRule } from "./holds.ts";

// Keep registration identity inside the host. A matching name or a relay's classes
// do not establish that a particular rule is part of a check.
const chains = new WeakMap<HoldCheck, readonly HoldRule[]>();

export function recordHoldRules(
	check: HoldCheck,
	rules: readonly HoldRule[],
): void {
	chains.set(check, rules);
}

export function hasHoldRule(check: HoldCheck, rule: HoldRule): boolean {
	return chains.get(check)?.includes(rule) === true;
}
