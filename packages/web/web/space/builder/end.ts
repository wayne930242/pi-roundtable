import { type MouseEvent, useLayoutEffect, useRef } from "react";
import { reducedMotion } from "../../lib/motion.ts";

/** So near to its end it counts as there: a browser rounds the places. */
const NEAR = 8;
const atEnd = (box: HTMLElement): boolean =>
	box.scrollHeight - box.clientHeight - box.scrollTop <= NEAR;

/**
 * Keeps a box that scrolls at its end while what is in it grows, or the box itself gets lower, until he
 * scrolls up; at the end again, or with an act of his own (`acted`), it goes on. `ready`: what it holds
 * is there, so that from then on it glides.
 */
export function useEnd(ready: boolean, acted: number) {
	const scroll = useRef<HTMLDivElement>(null);
	const inside = useRef<HTMLDivElement>(null);
	const now = useRef({ held: true, top: 0, opened: false, settled: false });
	const known = useRef(ready);
	known.current = ready;

	const follow = () => {
		const box = scroll.current;
		const is = now.current;
		// A dialog that is not open yet has no height.
		if (!box?.clientHeight || !is.held) return;
		box.scrollTo?.({
			top: box.scrollHeight,
			behavior: is.settled && !reducedMotion() ? "smooth" : "instant",
		});
		is.settled = known.current;
	};
	const followRef = useRef(follow);
	followRef.current = follow;

	useLayoutEffect(() => {
		const box = scroll.current;
		if (!box || !inside.current) return;
		const is = now.current;
		const moved = () => {
			if (!box.clientHeight) return;
			if (atEnd(box)) is.held = true;
			else if (box.scrollTop < is.top) is.held = false;
			is.top = box.scrollTop;
		};
		const sizes = new ResizeObserver(() => {
			// What he opened himself stays under his finger.
			if (is.opened) is.held = atEnd(box);
			is.opened = false;
			followRef.current();
		});
		box.addEventListener("scroll", moved, { passive: true });
		sizes.observe(box);
		sizes.observe(inside.current);
		return () => {
			box.removeEventListener("scroll", moved);
			sizes.disconnect();
		};
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: an act of his is what takes it to the end
	useLayoutEffect(() => {
		now.current.held = true;
		followRef.current();
	}, [ready, acted]);

	/** For a press in it: one that folds something open or shut is no news. */
	const own = (event: MouseEvent) => {
		if ((event.target as Element).closest("summary, [aria-expanded]"))
			now.current.opened = true;
	};
	return { scroll, inside, own };
}
