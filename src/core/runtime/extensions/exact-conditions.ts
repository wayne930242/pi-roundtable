import type { HoldContext } from "../../plugin-api/holds.ts";
import { withinEffect } from "../../plugin-api/managed-effect.ts";
import { InvalidOperation } from "../approval-record.ts";

/** A relay can seal async facts alongside its normal policy. The hash, never a callback,
 * is compared at every inspection, including after restart. */
export interface Conditions {
	plan: string;
	policy: string;
}
const inspections = new WeakMap<HoldContext, Conditions>();
export function sealConditions(context: HoldContext, value: Conditions) {
	if (inspections.has(context)) throw new InvalidOperation();
	inspections.set(context, Object.freeze({ ...value }));
}
export function conditionsOf(context: HoldContext) {
	const conditions = inspections.get(context);
	return conditions ? { conditions } : {};
}

/** Pi passes the very validated object to execute. Equal inputs, cloned objects and reused
 * model ids cannot recover the fence. A second use of the same object is an error. */
export interface ExactConditions {
	readonly plan: string;
	verify(): Promise<boolean>;
}
const grants = new WeakMap<object, ExactConditions | null>();
export function conditionInput<T extends object>(
	input: T,
	conditions: Conditions | undefined,
	verify: () => Promise<boolean>,
): T {
	if (conditions) {
		if (grants.has(input)) throw new InvalidOperation();
		grants.set(input, Object.freeze({ plan: conditions.plan, verify }));
	}
	return input;
}
/** The relay and defineTool receive separate one-shot lookups on the same input.
 * Neither may issue a fresh approval or consume the other's proof. */
export function exactExecution<T>(
	input: object,
	call: { name: string; id: string },
	binding: { target: string; provider: string },
	conditions: Conditions | undefined,
	current: () => boolean,
	verify: () => Promise<boolean>,
	run: () => Promise<T>,
) {
	conditionInput(input, conditions, verify);
	return withinEffect(input, call.name, call.id, binding, current, verify, run);
}

export function takeConditions(input: object) {
	const grant = grants.get(input);
	if (grant === null) throw new InvalidOperation();
	if (grant) grants.set(input, null);
	return grant;
}
