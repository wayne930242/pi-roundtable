import { type PointerEvent, useRef } from "react";
import { reducedMotion } from "./motion.ts";
import { blocksSwipe, overPage } from "./swipe.ts";

/** How far a finger moves before the page is its to pull. */
const TAKE = 8;
/** How far down or up a finger moves before it is scrolling. */
const SCROLL = 10;
/** Past this, or let go at this speed (px per ms) after a short way, the page leaves. */
const FAR = 110;
const FLICK = 0.55;
const FLICK_FAR = 30;
/** The last stretch of the drag that the finger's speed is read from. */
const SPEED_MS = 100;

export const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";

/** Whether a finger let go at `dx`, moving right at `speed`, takes the page away. */
export const leaves = (dx: number, speed: number): boolean =>
	dx > FAR || (speed > FLICK && dx > FLICK_FAR);

interface Drag {
	pointer: number;
	x: number;
	y: number;
	/** Once the page is the finger's. */
	taken: boolean;
	trail: { x: number; at: number }[];
}

const offset = (x: number) => `translate3d(${x}px, 0, 0)`;

/** Puts a page let go part of the way back in its place. */
export function settleBack(page: HTMLElement, dx: number): void {
	page.style.transform = "";
	if (dx > 0 && !reducedMotion())
		page.animate?.([{ transform: offset(dx) }, { transform: "none" }], {
			duration: 190,
			easing: EASE_OUT,
		});
}

/**
 * The swipe that takes a phone's detail page back to what it lies over: from anywhere on the page,
 * the page follows the finger until it lets go. A field, selected text and anything that scrolls
 * sideways keep their touches.
 */
export function useBackSwipe(on: {
	enabled: boolean;
	/** The finger took the page: what lies under it shows. */
	take(): void;
	/** The finger let go: back, with the page this far along, or not. */
	drop(page: HTMLElement, dx: number, back: boolean): void;
}) {
	const drag = useRef<Drag>(undefined);
	const cancel = (page: HTMLElement) => {
		const last = drag.current;
		drag.current = undefined;
		if (last?.taken) on.drop(page, travelled(last), false);
	};
	return {
		onPointerDown(event: PointerEvent<HTMLElement>) {
			if (!on.enabled || event.pointerType !== "touch") return;
			const page = event.currentTarget;
			// A second finger is not a swipe any more.
			if (drag.current) return cancel(page);
			if (
				overPage(event.target, page) ||
				blocksSwipe(event.target, page) ||
				window.getSelection()?.isCollapsed === false
			)
				return;
			drag.current = {
				pointer: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				taken: false,
				trail: [{ x: event.clientX, at: event.timeStamp }],
			};
		},
		onPointerMove(event: PointerEvent<HTMLElement>) {
			const held = drag.current;
			if (!held || held.pointer !== event.pointerId) return;
			const dx = event.clientX - held.x;
			const dy = Math.abs(event.clientY - held.y);
			if (!held.taken) {
				if (dx <= -TAKE || (dy > SCROLL && dy > Math.abs(dx))) {
					drag.current = undefined;
					return;
				}
				if (dx < TAKE) return;
				held.taken = true;
				event.currentTarget.setPointerCapture?.(event.pointerId);
				on.take();
			}
			held.trail = [
				...held.trail.filter((one) => event.timeStamp - one.at <= SPEED_MS),
				{ x: event.clientX, at: event.timeStamp },
			];
			event.currentTarget.style.transform = offset(travelled(held));
		},
		onPointerUp(event: PointerEvent<HTMLElement>) {
			const held = drag.current;
			if (!held || held.pointer !== event.pointerId) return;
			drag.current = undefined;
			if (!held.taken) return;
			const first = held.trail[0];
			const last = held.trail.at(-1);
			const rested = !last || event.timeStamp - last.at > SPEED_MS;
			const speed =
				first && last && !rested && last.at > first.at
					? (last.x - first.x) / (last.at - first.at)
					: 0;
			const dx = travelled(held);
			on.drop(event.currentTarget, dx, leaves(dx, speed));
		},
		onPointerCancel(event: PointerEvent<HTMLElement>) {
			if (drag.current?.pointer === event.pointerId)
				cancel(event.currentTarget);
		},
	};
}

const travelled = (drag: Drag) =>
	Math.max(0, (drag.trail.at(-1)?.x ?? drag.x) - drag.x);
