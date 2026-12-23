import { EASE_OUT } from "./back-swipe.ts";
import { reducedMotion } from "./motion.ts";

// A card that opens or folds changes its height at once, and what stands around it glides to its
// new place. Only `transform` moves, so the scroll and the layout are right from the first frame.

const GLIDE_MS = 220;

const ROWS = ".messages > li";
const CARDS = ".note-slot";
/** Whether the element can move on its own; a test's page has no animations. */
const still = (node: Element) =>
	reducedMotion() || typeof node.animate !== "function";

/** What still glides; the next change starts from where it is. */
const running = new Set<Animation>();

const topOf = (node: Element) => node.getBoundingClientRect().top;

/** Remembers where the rows of a conversation stand, and returns what lets them glide from there. */
export function glide(box: HTMLElement): () => void {
	if (still(box)) return () => undefined;
	const was = new Map(
		[...box.querySelectorAll(`${ROWS}, ${CARDS}`)].map(
			(node) => [node, topOf(node)] as const,
		),
	);
	return () => {
		for (const one of running) one.cancel();
		running.clear();
		// Every place is read before anything moves.
		const now = [...was].flatMap(([node, top]) => {
			if (!node.isConnected) return [];
			const { top: to, bottom } = node.getBoundingClientRect();
			return [{ node, by: top - to, top: to, bottom }];
		});
		const moved = new Map(now.map(({ node, by }) => [node, by]));
		const view = box.getBoundingClientRect();
		for (const { node, by: all, top, bottom } of now) {
			const row = node.matches(ROWS) ? null : node.closest(ROWS);
			const by = all - ((row && moved.get(row)) ?? 0);
			if (
				Math.abs(by) < 1 ||
				Math.min(top, top + by) > view.bottom ||
				Math.max(bottom, bottom + by) < view.top
			)
				continue;
			const one = node.animate(
				[{ transform: `translate3d(0, ${by}px, 0)` }, { transform: "none" }],
				{ duration: GLIDE_MS, easing: EASE_OUT },
			);
			running.add(one);
			one.onfinish = () => running.delete(one);
		}
	};
}

/** Lets a card in, or its new side. */
export function appear(node: HTMLElement | null, from: Keyframe, ms: number) {
	if (node && !still(node))
		node.animate([from, { opacity: 1, transform: "none" }], {
			duration: ms,
			easing: EASE_OUT,
		});
}

/** Brings what the keyboard went to into view: a card that grew past the end, or folded above the start. */
export function reveal(node: HTMLElement): void {
	const box = node.closest(".room-scroll, .task-content");
	const slot = node.closest(CARDS);
	if (!box || !slot) return;
	const view = box.getBoundingClientRect();
	const { top, bottom } = slot.getBoundingClientRect();
	if (bottom > view.bottom)
		box.scrollTop += Math.min(bottom - view.bottom + 12, top - view.top - 12);
	else if (top < view.top) box.scrollTop -= view.top - top + 12;
}
