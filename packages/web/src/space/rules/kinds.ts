import { SERIES_FIELD } from "../catalog.ts";
import { LIMITS } from "../limits.ts";
import type { Cond, Field, FieldType, Id, Kind, Literal } from "../types.ts";
import { FIELD_RESERVED, type Raw, type Reader, step } from "./reader.ts";

/** What a query reads: a kind, or a source's series, which has one number. */
export interface Target {
	kind?: Kind;
	fields: ReadonlyMap<Id, Field>;
	/** Some of its fields could not be read. */
	partial?: boolean;
}

export const SERIES: Target = {
	fields: new Map([
		[
			SERIES_FIELD,
			{ id: SERIES_FIELD, name: SERIES_FIELD, type: "number" as const },
		],
	]),
};
export const targetOf = (kind: Kind, r: Reader): Target => ({
	kind,
	partial: r.halfRead.has(kind.id),
	fields: new Map(kind.fields.map((field) => [field.id, field])),
});

/** The numbers of a target still in use, in order; charts draw the first one or two. */
export const numbersOf = ({ fields }: Target): Field[] =>
	[...fields.values()].filter(
		(field) => field.type === "number" && !field.retired,
	);

/** What a value of each field type is in JSON. */
const HOLDS: Record<FieldType, "number" | "string" | "boolean"> = {
	number: "number",
	text: "string",
	choice: "string",
	check: "boolean",
};
const TYPES = Object.keys(HOLDS) as FieldType[];
/** Keys that only fields of one type have. */
const OWN_KEYS: Record<string, FieldType> = {
	unit: "number",
	as: "number",
	min: "number",
	max: "number",
	step: "number",
	choices: "choice",
};
const ORDER = ["gt", "gte", "lt", "lte"];

/** A field that is there and in use. */
export function liveField(
	r: Reader,
	target: Target,
	id: unknown,
	path: string,
): Field | undefined {
	const field = typeof id === "string" ? target.fields.get(id) : undefined;
	if (!field && target.partial) return;
	if (!field)
		return r.add(
			"unknown_field",
			path,
			`must be one of: ${[...target.fields.keys()].join(", ")}`,
		);
	if (field.retired)
		return r.add("retired", path, `field \`${field.id}\` is retired`);
	return field;
}

export function readConds(
	r: Reader,
	value: unknown,
	path: string,
	target: Target,
): Cond[] | undefined {
	return r.list(value, path, { min: 1, max: LIMITS.conds }, (item, path) => {
		const raw = r.object(item, path);
		if (!raw) return;
		r.only(raw, path, ["f", "op", "v"]);
		const field = r.need(raw, path, "f", (id, path) =>
			liveField(r, target, id, path),
		);
		const op = r.need(raw, path, "op", (op, path) =>
			r.pick(op, path, ["eq", "ne", "gt", "gte", "lt", "lte"] as const),
		);
		const v = r.need(raw, path, "v", (v) => v);
		if (!field || !op || v === undefined) return;
		if (ORDER.includes(op) && field.type !== "number")
			return r.add(
				"bad_condition",
				step(path, "op"),
				`\`${field.id}\` is no number, so only eq and ne compare it`,
			);
		if (typeof v !== HOLDS[field.type])
			return r.add(
				"bad_condition",
				step(path, "v"),
				`\`${field.id}\` holds a ${HOLDS[field.type]}`,
			);
		if (typeof v === "number" && r.number(v, step(path, "v")) === undefined)
			return;
		if (
			typeof v === "string" &&
			r.text(v, step(path, "v"), LIMITS.text) === undefined
		)
			return;
		if (field.choices && !field.choices.includes(v as string))
			return r.add(
				"bad_condition",
				step(path, "v"),
				`must be one of the field's choices: ${field.choices.join(", ")}`,
			);
		return { f: field.id, op, v: v as Literal };
	});
}

function readField(r: Reader, value: unknown, path: string): Field | undefined {
	const raw = r.object(value, path);
	if (!raw) return;
	r.only(raw, path, [
		"id",
		"name",
		"type",
		...Object.keys(OWN_KEYS),
		"optional",
		"retired",
	]);
	const id = r.need(raw, path, "id", (v, path) =>
		r.id(v, path, FIELD_RESERVED),
	);
	const name = r.need(raw, path, "name", (v, path) =>
		r.text(v, path, LIMITS.name),
	);
	const type = r.need(raw, path, "type", (v, path) => r.pick(v, path, TYPES));
	if (!type) return;
	for (const [key, only] of Object.entries(OWN_KEYS))
		if (Object.hasOwn(raw, key) && type !== only)
			r.add(
				"field_key",
				step(path, key),
				`only a ${only} field has \`${key}\``,
			);
	const number = (key: string) =>
		r.may(raw, path, key, (v, path) => r.number(v, path));
	const [min, max, stepBy] = [number("min"), number("max"), number("step")];
	if (min !== undefined && max !== undefined && min > max)
		r.add("out_of_range", step(path, "max"), "`max` is below `min`");
	if (stepBy !== undefined && stepBy <= 0)
		r.add("out_of_range", step(path, "step"), "`step` must be above 0");
	const choices =
		type === "choice"
			? r.need(raw, path, "choices", (v, path) =>
					r.list(
						v,
						path,
						LIMITS.choices,
						(one, path) => r.text(one, path, LIMITS.name),
						(one) => one,
					),
				)
			: undefined;
	const unit = r.may(raw, path, "unit", (v, path) =>
		r.text(v, path, LIMITS.name),
	);
	const as = r.may(raw, path, "as", (v, path) =>
		r.pick(v, path, ["plain", "minutes"] as const),
	);
	const mark = (key: string) =>
		r.may(raw, path, key, (v, path) => r.mark(v, path));
	const optional = mark("optional");
	const retired = mark("retired");
	if (id === undefined || name === undefined) return;
	return {
		id,
		name,
		type,
		...(unit !== undefined && { unit }),
		...(as && { as }),
		...(min !== undefined && { min }),
		...(max !== undefined && { max }),
		...(stepBy !== undefined && { step: stepBy }),
		...(choices && { choices }),
		...(optional && { optional }),
		...(retired && { retired }),
	};
}

/** The field ids a `show` names, in order; undefined when it is not made of `{field}` and plain text. */
export function showFields(show: string): Id[] | undefined {
	const ids: Id[] = [];
	const rest = show.replace(/\{([^{}]*)\}/g, (_, id: string) => {
		ids.push(id);
		return "";
	});
	return /[{}]/.test(rest) || ids.length === 0 ? undefined : ids;
}

function readKind(r: Reader, value: unknown, path: string): Kind | undefined {
	const raw = r.object(value, path);
	if (!raw) return;
	r.only(raw, path, ["id", "name", "fields", "show", "flag", "retired"]);
	const id = r.need(raw, path, "id", (v, path) => r.id(v, path));
	const name = r.need(raw, path, "name", (v, path) =>
		r.text(v, path, LIMITS.name),
	);
	const fields =
		r.need(raw, path, "fields", (v, path) => {
			const list = r.list(
				v,
				path,
				{ min: 1, max: Number.POSITIVE_INFINITY },
				(v, path) => readField(r, v, path),
				(field) => field.id,
			);
			if (!list) return;
			const live = list.filter((field) => !field.retired).length;
			if (live > LIMITS.fields)
				r.add("too_many", path, `at most ${LIMITS.fields} fields in use`);
			if (live === 0 && list.length > 0)
				r.add("too_few", path, "at least one field must be in use");
			return list;
		}) ?? [];
	const kind: Kind = { id: id ?? "", name: name ?? "", fields, show: "" };
	if (!Array.isArray(raw.fields) || fields.length < raw.fields.length)
		r.halfRead.add(kind.id);
	if (id === undefined) r.lostKind = true;
	const target = targetOf(kind, r);
	kind.show =
		r.need(raw, path, "show", (v, path) => {
			const show = r.text(v, path, LIMITS.text);
			if (show === undefined) return;
			const ids = showFields(show);
			if (!ids)
				return r.add(
					"bad_show",
					path,
					"write fields as {id} between plain text, at least one",
				);
			for (const id of ids) liveField(r, target, id, path);
			return show;
		}) ?? "";
	const flag = r.may(raw, path, "flag", (v, path) => {
		const raw = r.object(v, path);
		if (!raw) return;
		r.only(raw, path, ["label", "any"]);
		const label = r.need(raw, path, "label", (v, path) =>
			r.text(v, path, LIMITS.name),
		);
		const any = r.need(raw, path, "any", (v, path) =>
			readConds(r, v, path, target),
		);
		return label !== undefined && any ? { label, any } : undefined;
	});
	if (flag) kind.flag = flag;
	if (r.may(raw, path, "retired", (v, path) => r.mark(v, path)))
		kind.retired = true;
	return id === undefined ? undefined : kind;
}

export function readKinds(r: Reader, raw: Raw): Kind[] {
	const kinds =
		r.need(raw, "", "kinds", (v, path) =>
			r.list(
				v,
				path,
				{ min: 0, max: Number.POSITIVE_INFINITY },
				(v, path) => readKind(r, v, path),
				(kind) => kind.id,
			),
		) ?? [];
	if (kinds.filter((kind) => !kind.retired).length > LIMITS.kinds)
		r.add("too_many", "/kinds", `at most ${LIMITS.kinds} kinds in use`);
	return kinds;
}
