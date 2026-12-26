import { numberField } from "./answers.ts";
import { SERIES_FIELD } from "./catalog.ts";
import { partsOf } from "./parts.ts";
import { showFields } from "./rules/kinds.ts";
import { type SharedView, sharedView } from "./shared-view.ts";
import type { Id, Query, QueryRow, SpaceDef } from "./types.ts";

/** One reading, independent of its alias and of which part(s) requested it. Each key
 * describes a distinct disclosure, its value the fields behind that disclosure. */
export interface Sent {
	id: Id;
	query: Query;
	facts: Map<string, Id[]>;
}

/** Ask the very projection that serves the page. Probe both a complete record and
 * one missing every optional field: a list can fall back to the record's text. */
export function sentBy(
	def: SpaceDef,
	view: Pick<SharedView, "def" | "tell"> = sharedView(def),
): Sent[] {
	// A chart grants a choice of periods for the entire answer, not just the chart.
	const charts = partsOf(view.def, "Chart");
	return Object.keys(view.def.queries).flatMap((id) => {
		const query = def.queries[id];
		if (!query) return [];
		const { from, pick } = query;
		const kind = query.daily
			? undefined
			: def.kinds.find((one) => one.id === from);
		const fields = kind
			? kind.fields.filter((f) => !f.retired).map((f) => f.id)
			: [SERIES_FIELD];
		const number = kind ? numberField(query, kind)?.id : SERIES_FIELD;
		const text = kind ? (showFields(kind.show) ?? []) : [SERIES_FIELD];
		const marker = { text: "x", value: 1, at: "x", when: "x" };
		const row: QueryRow = {
			...marker,
			id: "x",
			kind: kind?.id ?? null,
			version: null,
			flag: true,
			vals: Object.fromEntries(fields.map((f) => [f, 1])),
		};
		const answer = view.tell(id, {
			...marker,
			name: "x",
			rows: pick === "rows" ? [row, { ...row, vals: {} }] : [],
		});
		const facts = new Map<string, Id[]>();
		const [full, empty] = answer.rows;
		if (query.daily) {
			// A calendar row supplies no record, show text, flag or author. The day
			// itself is fixed; its value (even zero vs missing) can disclose entries.
			const ids = query.of ? [query.of] : [];
			const exact =
				full && (full.value !== null || Object.hasOwn(full.vals, SERIES_FIELD));
			if (exact || full?.text)
				facts.set(`daily:rows:${exact ? "number" : "rounded"}`, ids);
			if (!exact && (answer.value !== null || (!full?.text && answer.text)))
				facts.set(
					`daily:today:${answer.value !== null ? "number" : "rounded"}`,
					ids,
				);
		} else if (full) {
			facts.set("record", []);
			for (const f of Object.keys(full.vals)) facts.set(`field:${f}`, [f]);
			if (full.at) facts.set("when", []);
			if (full.value !== null && number) facts.set(`value:${number}`, [number]);
			if (full.text) facts.set(`text:${text.join()}`, text);
			else if (empty?.text) {
				const missing = fields.find(
					(f) =>
						!view.tell(id, {
							...marker,
							name: "x",
							rows: [{ ...row, vals: { [f]: 1 } }],
						}).rows[0]?.text,
				);
				facts.set(`fallback:${missing}:${text.join()}`, text);
			}
			if (full.flag && kind?.flag)
				facts.set(
					`flag:${JSON.stringify(kind.flag.any)}`,
					kind.flag.any.map((c) => c.f),
				);
		}
		// Unlike a calendar row's date, a daily answer's date is blank until
		// the first matching record, even if a part reads only /when.
		if (answer.at)
			facts.set("newest", query.daily && query.of ? [query.of] : []);
		if (pick === "last") {
			if (answer.text) facts.set(`text:${text.join()}`, text);
			if (answer.value !== null && number)
				facts.set(`value:${number}`, [number]);
		} else if (pick !== "rows" && (answer.value !== null || answer.text)) {
			const of = pick === "count" ? undefined : number;
			facts.set(
				`${pick}:${of}:${answer.value === null ? "rounded" : "number"}`,
				of ? [of] : [],
			);
		}
		if (!facts.size) return [];
		const days = new Set(
			charts.flatMap(({ props }) =>
				props.query === id ? (props.ranges ?? []) : [],
			),
		);
		days.delete(query.days ?? 0);
		return [
			{ id, query, facts },
			...[...days].map((days) => ({ id, query: { ...query, days }, facts })),
		];
	});
}
