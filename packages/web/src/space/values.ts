import type { ValueFault } from "./api-types.ts";
import { LIMITS } from "./limits.ts";
import type { Field, Id, Kind, Literal, Vals } from "./types.ts";

/** Values as they were sent, by field; null for one to be emptied. */
export type Given = Readonly<Record<string, unknown>>;

type Read = { value: Literal | undefined } | { fault: ValueFault };

/** Whether a number stands on a step counted from the field's `min`, but for the rounding of floats. */
function onStep(value: number, { min = 0, step }: Field): boolean {
	if (step === undefined) return true;
	const steps = (value - min) / step;
	return Math.abs(steps - Math.round(steps)) < 1e-6;
}

function readNumber(field: Field, value: unknown): Read {
	if (typeof value !== "number" || Number.isNaN(value))
		return { fault: "wrong_type" };
	if (value < Math.max(field.min ?? -LIMITS.number, -LIMITS.number))
		return { fault: "too_small" };
	if (value > Math.min(field.max ?? LIMITS.number, LIMITS.number))
		return { fault: "too_large" };
	return onStep(value, field) ? { value } : { fault: "off_step" };
}

function readValue(field: Field, value: unknown): Read {
	if (value === null) return { value: undefined };
	switch (field.type) {
		case "number":
			return readNumber(field, value);
		case "check":
			return typeof value === "boolean" ? { value } : { fault: "wrong_type" };
		case "text":
		case "choice":
			if (typeof value !== "string") return { fault: "wrong_type" };
			if (value.trim() === "") return { value: undefined };
			if (!value.isWellFormed() || value.includes("\0"))
				return { fault: "bad_text" };
			return field.type === "text" || field.choices?.includes(value)
				? { value }
				: { fault: "no_choice" };
	}
}

/**
 * The values of a record after what was sent: of a new one, or with `before` of one that is there,
 * where only what is named changes. A value that stays as it was is not judged again, since an
 * older version may have let it in. `changed`: a field was named that the kind does not have in use.
 */
export function valuesOf(
	kind: Kind,
	given: Given,
	before?: Vals,
): { vals: Vals } | { fields: Record<Id, ValueFault> } | "changed" {
	const live = new Map(
		kind.fields
			.filter((field) => !field.retired)
			.map((field) => [field.id, field]),
	);
	const vals = new Map(Object.entries(before ?? {}));
	const faults: [Id, ValueFault][] = [];
	for (const [id, sent] of Object.entries(given)) {
		const field = live.get(id);
		if (!field) return "changed";
		if (vals.has(id) && vals.get(id) === sent) continue;
		const read = readValue(field, sent);
		if ("fault" in read) faults.push([id, read.fault]);
		else if (read.value === undefined) vals.delete(id);
		else vals.set(id, read.value);
	}
	const asked = before ? Object.keys(given) : live.keys();
	for (const id of asked) {
		const field = live.get(id);
		// A check that was never ticked reads as false.
		if (!field || field.optional || field.type === "check" || vals.has(id))
			continue;
		if (!faults.some(([other]) => other === id)) faults.push([id, "missing"]);
	}
	return faults.length
		? { fields: Object.fromEntries(faults) }
		: { vals: Object.fromEntries(vals) };
}
