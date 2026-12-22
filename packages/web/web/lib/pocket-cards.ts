import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import type { PocketSuggestion } from "../../src/api-types.ts";
import { linesAfter } from "./pocket-merge.ts";
import type { Caret } from "./pocket-text.ts";

// The suggestions as they stand between the fields of a note. They come and go by themselves, and
// must not move what the person writes or reads.

export type Cards = readonly PocketSuggestion[];

/** The lines the cards stand under, as one word. */
export const linesOf = (cards: Cards): string =>
	cards.map((one) => one.at).join();
export const sameCards = (a: Cards, b: Cards): boolean =>
	a.length === b.length && a.every(({ id }, n) => id === b[n]?.id);

/**
 * The cards to draw, and the ones the page still shows with the text they stand in. A card cuts the
 * field it stands in, so while the person is `busy` there, with a word being composed or a
 * selection, none comes or goes.
 */
export function useCards(
	suggestions: Cards,
	body: string,
	busy: boolean,
): { cards: Cards; drawn: { body: string; cards: Cards } } {
	const last = useRef<{ body: string; cards: Cards }>({ body, cards: [] });
	const drawn = last.current;
	const cards = busy ? carryCards(drawn.cards, drawn.body, body) : suggestions;
	const owed = busy && cards !== suggestions;
	const [, redraw] = useReducer((count: number) => count + 1, 0);
	useEffect(() => {
		if (!owed) return;
		document.addEventListener("selectionchange", redraw);
		document.addEventListener("focusout", redraw);
		return () => {
			document.removeEventListener("selectionchange", redraw);
			document.removeEventListener("focusout", redraw);
		};
	}, [owed]);
	useLayoutEffect(() => {
		last.current = { body, cards };
	});
	return { cards, drawn };
}

/** The cards of `old` where their paragraphs stand in `next`. */
function carryCards(cards: Cards, old: string, next: string): Cards {
	if (old === next) return cards;
	const to = linesAfter(old, next);
	return cards.flatMap((one) => {
		const at = to[one.at];
		return at === undefined ? [] : [{ ...one, at }];
	});
}

/** The cards as they stand on the page. */
export interface Stand {
	cards: Cards;
	/** The height of each card above what the person looks at: above the edge of what is in view, or above the line of the caret. */
	above: ReadonlyMap<string, number>;
	/** How far the text is scrolled. */
	top: number;
}

export function standOf(
	root: HTMLElement,
	cards: Cards,
	line: number | undefined,
): Stand {
	const scroller = scrollerOf(root);
	const edge = scroller?.getBoundingClientRect().top ?? 0;
	const above = new Map(
		cards.flatMap(({ id, at }): [string, number][] => {
			const card = root.querySelector<HTMLElement>(`[data-suggestion="${id}"]`);
			if (!card) return [];
			return card.getBoundingClientRect().top < edge ||
				(line !== undefined && at < line)
				? [[id, card.offsetHeight]]
				: [];
		}),
	);
	return { cards, above, top: scroller?.scrollTop ?? 0 };
}

const scrollerOf = (root: HTMLElement) =>
	root.closest<HTMLElement>(".pocket-text");

/** The end of a card's paragraph in the text that came after the one it stood in. */
export function endOf(
	{ at }: PocketSuggestion,
	old: string,
	next: string,
): Caret | undefined {
	const line = linesAfter(old, next)[at];
	const text = line === undefined ? undefined : next.split("\n")[line];
	return line === undefined || text === undefined
		? undefined
		: { line, column: text.replace(/\r$/, "").length };
}

/** Scrolls by the cards that came and went above since `before`, so that everything else stays where it was. */
export function holdStill(
	root: HTMLElement,
	before: Stand,
	cards: Cards,
	line: number | undefined,
): void {
	const scroller = scrollerOf(root);
	if (!scroller) return;
	const now = standOf(root, cards, line);
	const only = ({ above }: Stand, { cards }: Stand) =>
		[...above]
			.filter(([id]) => !cards.some((one) => one.id === id))
			.reduce((sum, [, height]) => sum + height, 0);
	const by = only(now, before) - only(before, now);
	// Counted from where it stood: the browser may have scrolled a text that got shorter by itself.
	if (by) scroller.scrollTop = before.top + by;
}
