import { flushSync } from "react-dom";
import { EASE_OUT } from "../../lib/back-swipe.ts";
import { reducedMotion } from "../../lib/motion.ts";
import { onScreen } from "../../lib/pane.ts";

/** Runs a change of the width of the page at once, and lets its parts glide to their new places. */
export function glide(change: () => void): void {
	const parts = reducedMotion()
		? []
		: [
				...(onScreen(".space-stand")?.querySelectorAll<HTMLElement>(
					":is(.space-main, .space-side) > *, .space-books > *",
				) ?? []),
			];
	const before = parts.map((part) => part.getBoundingClientRect());
	flushSync(change);
	for (const [index, part] of parts.entries()) {
		const was = before[index];
		const now = part.getBoundingClientRect();
		if (!was || typeof part.animate !== "function") continue;
		const [x, y] = [was.left - now.left, was.top - now.top];
		if (x || y)
			part.animate(
				[
					{ transform: `translate3d(${x}px, ${y}px, 0)` },
					{ transform: "none" },
				],
				{ duration: 230, easing: EASE_OUT },
			);
	}
}
