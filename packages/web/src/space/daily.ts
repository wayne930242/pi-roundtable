import {
	digitsOf,
	NOTHING,
	type NumberWords,
	numberText,
	rowsAnswer,
} from "./answers.ts";
import { dayOf, daysBefore, whenOf } from "./clock.ts";
import type { Field, Query, QueryAnswer, QueryRow } from "./types.ts";

/** Both PostgreSQL and the Builder's samples give the days with matching records.
 * Keep the gaps in the calendar, including days before tracking began. */
export function dailyAnswer(
	head: Pick<QueryAnswer, "name" | "unit" | "as">,
	query: Query,
	field: Field | undefined,
	{ now, zone, words }: { now: Date; zone: string; words: NumberWords },
	values: ReadonlyMap<string, number | null>,
): QueryAnswer {
	const today = dayOf(now.toISOString(), zone);
	const days = Math.min(query.days ?? 0, query.limit ?? Infinity);
	const zero = query.daily === "sum" || query.daily === "count";
	let first = "";
	for (const day of values.keys()) if (!first || day < first) first = day;
	const rows = Array.from({ length: days }, (_, index): QueryRow => {
		const at = daysBefore(today, index);
		const value = values.get(at) ?? (zero && first && at >= first ? 0 : null);
		return {
			id: at,
			at,
			when: whenOf(at, zone, now),
			kind: null,
			version: null,
			value,
			vals: value === null ? {} : { value },
			text:
				value === null
					? NOTHING
					: numberText(value, {
							...(head.as && { as: head.as }),
							...(query.daily === "avg" && { digits: digitsOf(field) }),
							...words,
						}),
		};
	});
	return {
		...rowsAnswer(head, query, rows),
		...(!values.size && { at: null, when: "" }),
		value: rows[0]?.value ?? null,
		text: rows[0]?.text ?? NOTHING,
	};
}
