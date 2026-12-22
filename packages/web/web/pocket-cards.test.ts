import { expect, test } from "bun:test";
import { type Cards, holdStill, standOf } from "./lib/pocket-cards.ts";

// A text 1000 high in a view of 400, with room for a card of 172 under its first line.
const CARD = 172;
const one: Cards = [
	{ id: "a", at: 0, before: "One", after: "One more", reason: "Longer." },
];
function page(scrolled: number, cards: Cards) {
	let top = scrolled;
	const shown = { cards };
	const reach = () => 600 + shown.cards.length * CARD;
	const scroller = {
		getBoundingClientRect: () => ({ top: 0 }),
		// As a browser does it: no further than the text goes.
		get scrollTop() {
			top = Math.min(top, reach());
			return top;
		},
		set scrollTop(to: number) {
			top = Math.max(0, Math.min(to, reach()));
		},
	};
	const root = {
		closest: () => scroller,
		querySelector: () =>
			shown.cards.length
				? {
						offsetHeight: CARD,
						getBoundingClientRect: () => ({ top: 30 - scroller.scrollTop }),
					}
				: null,
	} as unknown as HTMLElement;
	const turn = (next: Cards, line?: number) => {
		const before = standOf(root, shown.cards, line);
		shown.cards = next;
		holdStill(root, before, next, line);
		return scroller.scrollTop;
	};
	return { turn };
}

test("a card that comes or goes above the view leaves the text where it is, at the end of it too", () => {
	const { turn } = page(572, []);
	expect(turn(one)).toBe(572 + CARD);
	// Without the card the text ends at 600, so the browser pulls it there before anything is done.
	expect(turn([])).toBe(572);
});

test("a card in view moves nothing, unless the caret stands under it", () => {
	expect(page(0, []).turn(one)).toBe(0);
	expect(page(0, []).turn(one, 3)).toBe(CARD);
});
