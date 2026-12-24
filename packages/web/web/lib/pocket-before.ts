import type { Hunk } from "./pocket-merge.ts";
import {
	changed,
	newWork,
	placesOf,
	type Row,
	type Text,
	textIn,
	textOf,
} from "./pocket-rows.ts";

// What the card offers where a knight's changes cannot be taken back.

/** A row that no knight wrote, as it stood when the first of the changes came to it. */
interface Held {
	row: Row;
	/** One of the changes took it away or wrote it anew. */
	cut: boolean;
}
/** The rows held by a text, by where they stand in it. */
type Places = Map<number, Held>;

/**
 * The rows that these changes, one after the other, took away or changed, as they were before; none
 * where they only put rows in. What others wrote between two of the changes is among them.
 */
export function rowsBefore(
	changes: readonly { before: string; after: string }[],
): string {
	const first = textOf(changes[0]?.before ?? "");
	const work = newWork();
	/** All that was ever held, in its order. */
	let all = first.rows.map((row): Held => ({ row, cut: false }));
	let left: Places = new Map(all.entries());
	let last = first;
	for (const { before, after } of changes) {
		const [from, to] = [textOf(before), textOf(after)];
		const since = changed(last, from, work);
		const its = changed(from, to, work);
		// All that is known where a text is too long to tell.
		if (!since || !its) return wordsOf(all, () => true);
		({ all, left } = wroteOn({ all, left }, last, from, since));
		for (const hunk of its)
			for (let at = hunk.from; at < hunk.to; at += 1) {
				const one = left.get(at);
				if (one) one.cut = true;
			}
		left = moveTo(placesOf(from, its), left);
		last = to;
	}
	return wordsOf(all, ({ cut }) => cut);
}

/** What is held once others made `now` of `last`: also the rows they wrote, but none they only moved. */
function wroteOn(
	{ all, left }: { all: Held[]; left: Places },
	last: Text,
	now: Text,
	hunks: readonly Hunk[],
): { all: Held[]; left: Places } {
	const places = moveTo(placesOf(last, hunks), left);
	/** The rows that went from their place, by what they say; nothing is held by a knight's. */
	const gone = new Map<string, (Held | undefined)[]>();
	const goes = (raw: string, one: Held | undefined) => {
		const text = textIn(raw);
		const some = gone.get(text);
		if (some) some.push(one);
		else gone.set(text, [one]);
	};
	const put: { at: number; row: Row }[] = [];
	let shift = 0;
	for (const { from, to, lines } of hunks) {
		for (let at = from; at < to; at += 1)
			goes(last.rows[at]?.raw ?? "", left.get(at));
		for (const [n, raw] of lines.entries()) {
			const at = from + shift + n;
			put.push({ at, row: now.rows[at] ?? { raw, above: "" } });
		}
		shift += lines.length - (to - from);
	}
	// A row that a change took away may have been put back since.
	for (const one of all) if (one.cut) goes(one.row.raw, one);

	const found = new Set<Held>();
	const written = put.filter(({ at, row }) => {
		const some = gone.get(textIn(row.raw)) ?? [];
		const n = some.findIndex((one) => !one || !found.has(one));
		if (n < 0) {
			if (!some.length) return true;
			// What stood in the place of a row that is found already: a knight's.
			some.shift();
			places.delete(at);
			return false;
		}
		const [one] = some.splice(n, 1);
		if (one) found.add(one);
		if (one && !one.cut) one.row = row;
		if (one) places.set(at, one);
		else places.delete(at);
		return false;
	});
	/** The new rows, each with the one in whose place it was written. */
	const made = new Map<Held, Held | undefined>();
	for (const { at, row } of written) {
		const old = places.get(at);
		const own = old && !found.has(old) ? old : undefined;
		if (own && !own.cut) own.row = row;
		else {
			const one = { row, cut: false };
			made.set(one, own);
			places.set(at, one);
		}
	}
	// Each goes below the row it stands under.
	const under = new Map<Held | undefined, Held[]>();
	let above: Held | undefined;
	for (let at = 0; at < now.rows.length; at += 1) {
		const one = places.get(at);
		if (!one) continue;
		if (!made.has(one)) above = one;
		else {
			above = made.get(one) ?? above;
			const some = under.get(above) ?? [];
			some.push(one);
			under.set(above, some);
		}
	}
	return {
		all: [undefined, ...all].flatMap((one) => [
			...(one ? [one] : []),
			...(under.get(one) ?? []),
		]),
		left: places,
	};
}

/** What is held by a row, by where that row went; dropped with a row that is gone. */
const moveTo = (places: ReadonlyMap<number, number>, held: Places): Places =>
	new Map(
		[...held].flatMap(([at, one]): [number, Held][] => {
			const to = places.get(at);
			return to === undefined ? [] : [[to, one]];
		}),
	);

/** Some of the rows, with the blank lines between those that stand together. */
const wordsOf = (all: readonly Held[], which: (one: Held) => boolean): string =>
	all
		.flatMap((one, n) => {
			if (!which(one)) return [];
			const before = all[n - 1];
			const { above, raw } = one.row;
			return [{ raw, above: before && which(before) ? above : "" }];
		})
		.map(({ above, raw }) => above + raw)
		.join("\n");
