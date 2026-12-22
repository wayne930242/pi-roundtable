import { EASE_OUT } from "./back-swipe.ts";
import { reducedMotion } from "./motion.ts";

// How the steady shell moves from one kept page to another. Only transform and opacity move, and the
// page that leaves stays drawn under the one that comes, so no frame between them is empty.

const OPEN_MS = 270;
const CLOSE_MS = 210;
const ROOT_MS = 220;
const ROOT_FADE_MS = 160;
const BESIDE_MS = 150;
/** How far a root comes in from, on the side its place in the bar is. */
const ROOT_SHIFT = 26;
const EASE_CLOSE = "cubic-bezier(.3,.7,.3,1)";

const right = "translate3d(100%, 0, 0)";

let ended: (() => void)[] = [];

/** Ends what still moves, at once: a second switch does not wait for the first. */
export function stopMoving(): void {
	const all = ended;
	ended = [];
	for (const end of all) end();
}

/** Plays `frames` on a page, with `behind` drawn until they end. */
function play(
	page: HTMLElement,
	behind: HTMLElement | null,
	frames: Keyframe[],
	options: KeyframeAnimationOptions,
	mark: string,
): void {
	if (reducedMotion() || typeof page.animate !== "function") return;
	const animation = page.animate(frames, options);
	page.dataset.moving = mark;
	if (behind) behind.dataset.under = "";
	const end = () => {
		animation.cancel();
		delete page.dataset.moving;
		if (behind) delete behind.dataset.under;
		ended = ended.filter((one) => one !== end);
	};
	ended.push(end);
	animation.finished.then(end, () => undefined);
}

/** A detail comes in from the right over what was there. */
export const slideIn = (page: HTMLElement, over: HTMLElement | null): void =>
	play(
		page,
		over,
		[{ transform: right }, { transform: "none" }],
		{ duration: OPEN_MS, easing: EASE_OUT },
		"over",
	);

/** A detail leaves to the right from where the finger left it. */
export const slideOut = (page: HTMLElement, from: number): void =>
	play(
		page,
		null,
		[{ transform: `translate3d(${from}px, 0, 0)` }, { transform: right }],
		{ duration: CLOSE_MS, easing: EASE_CLOSE },
		"over",
	);

/** One root gives way to another: a short step from its side, over the one that was there. */
export function stepIn(
	page: HTMLElement,
	over: HTMLElement | null,
	side: 1 | -1,
): void {
	play(
		page,
		over,
		[
			{ transform: `translate3d(${side * ROOT_SHIFT}px, 0, 0)`, opacity: 0 },
			{ opacity: 1, offset: ROOT_FADE_MS / ROOT_MS },
			{ transform: "none", opacity: 1 },
		],
		{ duration: ROOT_MS, easing: EASE_OUT },
		"over",
	);
}

/** On a wide screen a page only fades into its place. */
export const fadeIn = (page: HTMLElement, over: HTMLElement | null): void =>
	play(
		page,
		over,
		[{ opacity: 0.4 }, { opacity: 1 }],
		{ duration: BESIDE_MS, easing: EASE_OUT },
		"over",
	);
