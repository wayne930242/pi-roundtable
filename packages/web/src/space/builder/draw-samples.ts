import { numberField, recordText } from "../answers.ts";
import { partsOf } from "../parts.ts";
import { sampleOf, sampleState } from "../sample.ts";
import type { Field, Kind, QueryRow, SpaceDef } from "../types.ts";
import type { World } from "./world.ts";

/** Illustrate the mark on a chart with plausible neighbours, on the field's own steps. */
function near(field: Field, mark: number, index: number) {
	const { step = 1, min = Math.min(0, mark), max = Infinity } = field;
	const steps =
		Math.round((mark - min) / step) +
		([0, -1, 1, -2, 0, 1, -1][index % 7] ?? 0);
	const last = Math.floor((max - min) / step + 1e-9);
	return Number(
		(min + Math.max(0, Math.min(last, steps)) * step).toPrecision(12),
	);
}

/** The drawing has its own records. The checks still exercise both limits and long strings. */
export function drawingState(
	def: SpaceDef,
	{ sources }: Pick<World, "sources">,
) {
	const marks = new Map<Field, number>();
	for (const { props } of partsOf(def, "Chart")) {
		const query = def.queries[props.query];
		const kind = def.kinds.find((k) => k.id === query?.from);
		if (!kind || !query || query.daily === "count" || query.daily === "sum")
			continue;
		const fields =
			props.form === "pair"
				? kind.fields.filter((f) => !f.retired && f.type === "number")
				: [numberField(query, kind)];
		for (const [index, mark] of (props.limit ?? [props.goal]).entries()) {
			const field = fields[index];
			if (field && mark !== undefined) marks.set(field, mark);
		}
	}
	for (const kind of def.kinds) {
		for (const { f, v } of kind.flag?.any ?? []) {
			const field = kind.fields.find((field) => field.id === f);
			if (field && typeof v === "number" && !marks.has(field))
				marks.set(field, v);
		}
	}
	return sampleState(def, {
		sources,
		records(kind) {
			const records = sampleOf(kind);
			for (const field of kind.fields) {
				const mark = marks.get(field);
				if (mark === undefined) continue;
				for (const [i, row] of records.entries()) {
					if (row.vals[field.id] !== undefined)
						row.vals[field.id] = near(field, mark, i);
				}
			}
			return records;
		},
	});
}

/** Number the visible examples, not the original rows before sorting and filtering. */
export function worded(kind: Kind | undefined, rows: QueryRow[]): QueryRow[] {
	if (!kind) return rows;
	const fields = kind.fields.filter(
		(field) =>
			field.type === "text" &&
			!/^(notes?|remarks?|memo|comments?)$/i.test(field.id),
	);
	if (!fields.length) return rows;
	return rows.map((row, i) => {
		const vals = { ...row.vals };
		for (const field of fields)
			if (vals[field.id] !== undefined)
				vals[field.id] = `${field.name} ${i + 1}`;
		return { ...row, vals, text: recordText(kind, vals) };
	});
}
