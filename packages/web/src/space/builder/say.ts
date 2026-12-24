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

/** Names one after another; empty for none. */
export const listed = (names: readonly string[], say: Say): string =>
	names.reduce(
		(first, next) =>
			first ? fill(say("{first}, {next}"), { first, next }) : next,
		"",
	);
