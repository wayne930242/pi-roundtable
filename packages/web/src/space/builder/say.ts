/** Puts sentences together in the language of the host. */

/** A word of the page's own, in the host's language. */
export type Say = (words: string) => string;

/** The words with what their places stand for. What is put in is never read for places itself. */
export const fill = (
	words: string,
	values: Readonly<Record<string, string | number>>,
): string =>
	words.replace(/\{(\w+)\}/g, (place, key: string) =>
		Object.hasOwn(values, key) ? `${values[key]}` : place,
	);

/** The most names in one sentence. */
const AT_ONCE = 5;

/** The first names, and how many more there are. */
export function shortly(
	names: readonly string[],
	say: Say,
	limit = AT_ONCE,
): string {
	const more = names.length - limit;
	const first = listed(names.slice(0, limit), say);
	return more > 0
		? fill(say("{names} and {count} more"), { names: first, count: more })
		: first;
}

/** Names one after another; empty for none. */
export const listed = (names: readonly string[], say: Say): string =>
	names.reduce(
		(first, next) =>
			first ? fill(say("{first}, {next}"), { first, next }) : next,
		"",
	);
