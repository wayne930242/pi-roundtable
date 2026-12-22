import { type RefObject, useLayoutEffect, useRef } from "react";
import { EASE_OUT } from "./back-swipe.ts";
import { reducedMotion } from "./motion.ts";

// Papers of any height, side by side with no holes, still in their reading order: the list is a
// grid of rows one pixel high, and each paper spans as many as it is tall. The browser then puts
// the next paper into the column that ends first, and the order of the elements stays the wall's.

const MOVE_MS = 220;
/** How far past the edges of the window a paper still moves to its new place. */
const NEAR = 200;

interface Place {
	left: number;
	top: number;
}
const papers = (list: HTMLElement) =>
	[...list.children].filter((one) => one instanceof HTMLElement);
const slipOf = (item: HTMLElement) =>
	item.firstElementChild instanceof HTMLElement
		? item.firstElementChild
		: undefined;

function measure(list: HTMLElement): void {
	const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
	const heights = papers(list).map((item) => slipOf(item)?.offsetHeight ?? 0);
	papers(list).forEach((item, at) => {
		item.style.gridRowEnd = `span ${Math.max(1, Math.ceil((heights[at] ?? 0) + gap))}`;
	});
}

/** Lays the papers out. `order` names them in turn: when it changes, those that stay glide to their new places. */
export function usePaperWall(
	list: RefObject<HTMLElement | null>,
	order: string,
	/** The paper written just now, which comes up from the box it was written in. */
	fresh: RefObject<string | undefined>,
): void {
	const places = useRef(new Map<string, Place>());
	const sizes = useRef<ResizeObserver>(undefined);
	useLayoutEffect(() => {
		if (typeof ResizeObserver === "undefined") return;
		sizes.current = new ResizeObserver(() => {
			const wall = list.current;
			if (!wall) return;
			measure(wall);
			places.current = placesOf(wall);
		});
		return () => sizes.current?.disconnect();
	}, [list]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another order of papers is the trigger
	useLayoutEffect(() => {
		const wall = list.current;
		if (!wall) return;
		for (const item of papers(wall)) {
			const slip = slipOf(item);
			if (slip) sizes.current?.observe(slip);
		}
		measure(wall);
		const before = places.current;
		const now = placesOf(wall);
		places.current = now;
		const written = fresh.current;
		fresh.current = undefined;
		const still = reducedMotion();
		for (const item of papers(wall)) {
			const id = item.dataset.note ?? "";
			if (id === written) item.scrollIntoView?.({ block: "nearest" });
			const slip = slipOf(item);
			const to = now.get(id);
			const from = before.get(id);
			if (still || !slip || !to || typeof slip.animate !== "function") continue;
			if (id === written)
				slip.animate(
					[
						{ transform: "translate3d(0, 60px, 0) scale(0.9)", opacity: 0 },
						{ transform: "none", opacity: 1 },
					],
					{ duration: 260, easing: EASE_OUT },
				);
			else if (
				from &&
				(from.left !== to.left || from.top !== to.top) &&
				inSight(item)
			)
				slip.animate(
					[
						{
							transform: `translate3d(${from.left - to.left}px, ${from.top - to.top}px, 0)`,
						},
						{ transform: "none" },
					],
					{ duration: MOVE_MS, easing: EASE_OUT },
				);
		}
	}, [order]);
}

const placesOf = (list: HTMLElement) =>
	new Map(
		papers(list).map((item): [string, Place] => [
			item.dataset.note ?? "",
			{ left: item.offsetLeft, top: item.offsetTop },
		]),
	);
const inSight = (item: HTMLElement) => {
	const box = item.getBoundingClientRect();
	return box.bottom > -NEAR && box.top < window.innerHeight + NEAR;
};
