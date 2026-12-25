import type { ValueFault } from "../../src/api-types.ts";
import type { Field, Id, Kind, Literal, Vals } from "../../src/space/types.ts";
import { valuesOf } from "../../src/space/values.ts";

/** What stands in the fields of a record, as it was typed. */
export type Typed = Readonly<Record<Id, string | boolean>>;

export const liveFields = (kind: Kind): Field[] =>
	kind.fields.filter((field) => !field.retired);

export const typedValue = (value: Literal | undefined): string | boolean =>
	typeof value === "boolean" ? value : value === undefined ? "" : `${value}`;

/**
 * The words that none of the `shown` fields holds, such as those for a field a new version retired.
 * They are for him to copy or to throw away; a tick without its field tells nothing, and goes.
 */
export const beyond = (typed: Typed, shown: Iterable<Id>): Typed => {
	const seen = new Set(shown);
	return Object.fromEntries(
		Object.entries(typed).filter(
			([id, value]) =>
				!seen.has(id) && typeof value === "string" && value.trim() !== "",
		),
	);
};

/** All that he touched as one text: in a change, a field he emptied says something too. */
export const touchedIn = (typed: Typed): string =>
	JSON.stringify(
		Object.entries(typed).sort(([left], [right]) => (left < right ? -1 : 1)),
	);
/** The words as one text. In a new record an empty field and one never touched say the same. */
export const wordsOf = (typed: Typed): string =>
	touchedIn(
		Object.fromEntries(
			Object.entries(typed).filter(
				([, value]) => value !== "" && value !== false,
			),
		),
	);
/** Whether two pages hold the very same words. */
export const sameWords = (one: Typed, other: Typed): boolean =>
	wordsOf(one) === wordsOf(other);

/** A number as people type it: digits of any width, and a comma between thousands. */
function numberOf(text: string): number {
	const plain = text
		.normalize("NFKC")
		.trim()
		.replace(/^([-+]?\d{1,3})((?:,\d{3})+)(?=\.|$)/, (all) =>
			all.replaceAll(",", ""),
		);
	return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : Number.NaN;
}

type Read =
	| { vals: Vals; given: Record<Id, Literal | null> }
	| { fields: Record<Id, ValueFault> };

/**
 * The typed words as the values of a record, by the very rules the server has (`values.ts`), so
 * what does not fit is told before anything is sent. With `before`, `typed` holds the fields that
 * were touched, and nothing else of the record is judged.
 */
export function readTyped(kind: Kind, typed: Typed, before?: Vals): Read {
	const given: Record<Id, Literal | null> = {};
	for (const field of liveFields(kind)) {
		const value = Object.hasOwn(typed, field.id) ? typed[field.id] : undefined;
		if (value === undefined) continue;
		const empty = typeof value === "string" && value.trim() === "";
		if (empty) given[field.id] = null;
		else if (field.type === "number" && typeof value === "string")
			given[field.id] = numberOf(value);
		else given[field.id] = value;
	}
	const read = valuesOf(kind, given, before);
	// Only fields in use were given, so the kind cannot be another one.
	if (read === "changed") return { fields: {} };
	return "fields" in read ? read : { vals: read.vals, given };
}
