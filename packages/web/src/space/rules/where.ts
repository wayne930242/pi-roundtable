import { LIMITS } from "../limits.ts";
import type { Field, Where } from "../types.ts";
import { liveField, type Target } from "./kinds.ts";
import { isUiPath, type PathType } from "./paths.ts";
import type { World } from "./props.ts";
import { type Reader, step } from "./reader.ts";

const OPS = ["eq", "lte", "gte", "has"] as const;

/** The conditions that leave rows out on the page. Every kind the rows come from has the field. */
export function readWhere(
	w: World,
	value: unknown,
	path: string,
	targets: readonly Target[],
): Where[] | undefined {
	const { r } = w;
	return r.list(value, path, { min: 1, max: LIMITS.conds }, (item, path) => {
		const raw = r.object(item, path);
		if (!raw) return;
		r.only(raw, path, ["f", "op", "at", "any"]);
		const op = r.need(raw, path, "op", (v, path) => r.pick(v, path, OPS));
		const f = r.need(raw, path, "f", (v, path) => r.id(v, path));
		const any = r.may(raw, path, "any", (v, path) =>
			typeof v === "boolean" ? v : r.text(v, path, LIMITS.text),
		);
		const at = r.need(raw, path, "at", (at, path) => {
			if (!isUiPath(at))
				return r.add(
					"bad_path",
					path,
					"write /ui/<name>, which a field writes",
				);
			return at;
		});
		if (!op || !f || !at) return;
		const fields: Field[] = [];
		for (const target of targets) {
			const field = liveField(r, target, f, step(path, "f"));
			if (!field) return;
			fields.push(field);
		}
		const [first] = fields;
		// The queries have faults of their own.
		if (!first) return { f, op, at };
		const holds: PathType = first.type === "choice" ? "text" : first.type;
		const wants = op === "has" ? "text" : op === "eq" ? holds : "number";
		if (fields.some((field) => field.type !== first.type) || holds !== wants)
			return r.add(
				"bad_condition",
				step(path, "op"),
				`\`${op}\` cannot compare a ${first.type} field; has takes words, lte and gte numbers`,
			);
		w.paths.read(at, step(path, "at"), undefined, (type, offers) => {
			if (type !== wants)
				r.add(
					"bad_condition",
					step(path, "at"),
					`${at} holds a ${type}, \`${f}\` a ${wants}`,
				);
			else checkOffers(r, { f, op, at, any }, offers, first.choices, path);
		});
		return { f, op, at, ...(any !== undefined && { any }) };
	});
}

/** A choice nobody's record can have would show an empty page. */
function checkOffers(
	r: Reader,
	{ op, at, any }: Where,
	offers: readonly unknown[] | undefined,
	choices: readonly string[] | undefined,
	path: string,
): void {
	if (!offers) return;
	if (any !== undefined && !offers.includes(any))
		r.add(
			"bad_condition",
			step(path, "any"),
			`${at} is never this; it offers: ${offers.join(", ")}`,
		);
	const empty = offers.filter(
		(offer) => offer !== any && !choices?.includes(offer as string),
	);
	if (op === "eq" && choices && empty.length > 0)
		r.add(
			"bad_condition",
			step(path, "at"),
			`the field has no choice: ${empty.join(", ")}; name the one for all in \`any\``,
		);
}
