import { LIMITS } from "../limits.ts";
import { sampleAnswers, sampleOf } from "../sample.ts";
import type { Kind, SpaceDef } from "../types.ts";

const HOURS = [7, 12, 18, 22] as const;

/** The check's sample day starts with the morning reading. Before then use the
 * preceding day for the whole set, so a one-day query still sees one reading. */
export function sampleDay(now: Date): Date {
	const date = new Date(now);
	date.setUTCHours(HOURS[0], 20, 0, 0);
	if (date > now) date.setUTCDate(date.getUTCDate() - 1);
	return date;
}

/** The same record at the same hour in the prompt and on every load of the page. */
export function checkRecords(kind: Kind, until?: Date) {
	const records = sampleOf(kind, until ? { until } : {});
	for (const [index, record] of records.entries()) {
		const at = new Date(record.at);
		at.setUTCHours(HOURS[index % HOURS.length] ?? HOURS[0], 20, 0, 0);
		record.at = at.toISOString();
	}
	return records;
}

/** A series needs a day for every day queried, even on the other side of onDays.
 * Records of a kind are independent of that range and include any writes on the page. */
export function checkAnswers(
	def: SpaceDef,
	options: NonNullable<Parameters<typeof sampleAnswers>[1]>,
) {
	const records =
		options.records ?? ((kind: Kind) => checkRecords(kind, options.until));
	const answers: ReturnType<typeof sampleAnswers> = {};
	for (const [id, query] of Object.entries(def.queries)) {
		const count = Math.min(query.days ?? 14, LIMITS.rows);
		Object.assign(
			answers,
			sampleAnswers(
				{ ...def, queries: { [id]: query } },
				{
					...options,
					count,
					records,
				},
			),
		);
	}
	return answers;
}
