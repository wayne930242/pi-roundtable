import type { FaultCode, Field, Id, Kind, SpaceDef } from "../types.ts";
import { type Reader, step } from "./reader.ts";

const typesOf = ({ type, as, unit }: Field) =>
	`${type}${as === "minutes" ? " in minutes" : unit === undefined ? "" : ` in ${unit}`}`;

/** Whether an old number would mean something else now. A number without a unit may be given one. */
const otherUnit = (before: Field, now: Field): boolean =>
	(before.unit !== undefined && now.unit !== before.unit) ||
	(now.as ?? "plain") !== (before.as ?? "plain");

/** Whether every value `before` took is still taken, and what is in the way. */
function narrowed(before: Field, now: Field): string | undefined {
	if (
		now.min !== undefined &&
		!(before.min !== undefined && now.min <= before.min)
	)
		return "`min` may only go down or away";
	if (
		now.max !== undefined &&
		!(before.max !== undefined && now.max >= before.max)
	)
		return "`max` may only go up or away";
	if (now.step !== undefined) {
		const times = (before.step ?? 0) / now.step;
		if (times < 1 || Math.abs(times - Math.round(times)) > 1e-9)
			return "`step` may only become finer or go away";
		// Steps are counted from `min`, and from nothing without one.
		const moved = ((before.min ?? 0) - (now.min ?? 0)) / now.step;
		if (Math.abs(moved - Math.round(moved)) > 1e-6)
			return "`min` may only move by whole steps, or old values fall between them";
	}
	const gone = before.choices?.filter((one) => !now.choices?.includes(one));
	return gone?.length ? `choices still in use: ${gone.join(", ")}` : undefined;
}

/** What is wrong with a field for the records an older version of it let in. The one list of these rules. */
function* faultsFor(
	before: Field,
	now: Field,
): Generator<[code: FaultCode, why: string, at?: string]> {
	const old = typesOf(before);
	if (now.type !== before.type) {
		yield ["field_type", `was a ${old}; add a new field instead`, "type"];
		return;
	}
	if (otherUnit(before, now))
		yield [
			"field_unit",
			`old values were a ${old} and would mean something else; keep that, or add a new field instead`,
		];
	if (before.optional && !now.optional)
		yield [
			"field_required",
			"old records may lack it, so it stays optional",
			"optional",
		];
	const why = narrowed(before, now);
	if (why) yield ["field_narrowed", why];
}

/**
 * A record is never rewritten, so whatever an older definition let in has to read under the new
 * one, also after going back to one before it. No record is looked at.
 */
export function checkPast(
	r: Reader,
	kinds: readonly Kind[],
	previous: SpaceDef | undefined,
	past: readonly SpaceDef[],
): void {
	const at = (id: Id) => `/kinds/${kinds.findIndex((kind) => kind.id === id)}`;
	const now = new Map(kinds.map((kind) => [kind.id, kind]));
	const known = new Set<string>();
	/** Each fault of a field is told once, however many versions it is one for. */
	const told = new Set<string>();
	for (const before of previous?.kinds ?? []) {
		const kind = now.get(before.id);
		if (!kind) {
			r.add(
				"kind_gone",
				"/kinds",
				`\`${before.id}\` is missing; keep it, with \`retired: true\` if it is no longer wanted`,
			);
			continue;
		}
		const path = at(kind.id);
		for (const { id } of before.fields) {
			known.add(`${kind.id}.${id}`);
			if (!kind.fields.some((field) => field.id === id))
				r.add(
					"field_gone",
					`${path}/fields`,
					`\`${id}\` is missing; keep it, with \`retired: true\` if it is no longer wanted`,
				);
		}
		for (const [index, field] of kind.fields.entries())
			if (!known.has(`${kind.id}.${field.id}`) && !field.optional) {
				told.add(`${kind.id}.${field.id} field_required`);
				r.add(
					"field_required",
					`${path}/fields/${index}`,
					"old records lack a new field, so it needs `optional: true`",
				);
			}
	}
	for (const before of [...(previous ? [previous] : []), ...past])
		for (const { id, fields } of before.kinds)
			for (const was of fields) {
				const name = `${id}.${was.id}`;
				const index =
					now.get(id)?.fields.findIndex((field) => field.id === was.id) ?? -1;
				const field = now.get(id)?.fields[index];
				if (!field) continue;
				const path = `${at(id)}/fields/${index}`;
				for (const [code, why, part] of faultsFor(was, field)) {
					// An id left behind by going back to an older version still has records under it.
					const reused =
						!known.has(name) &&
						(code === "field_type" || code === "field_unit");
					const [as, where, text] = reused
						? ([
								"id_reused",
								path,
								`an earlier version used \`${name}\` for a ${typesOf(was)}; pick another id`,
							] as const)
						: [code, part ? step(path, part) : path, why];
					if (told.has(`${name} ${as}`)) continue;
					told.add(`${name} ${as}`);
					r.add(as, where, text);
				}
			}
}
