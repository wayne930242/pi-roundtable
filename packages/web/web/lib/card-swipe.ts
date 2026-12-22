import { type MouseEvent, type PointerEvent, useEffect, useRef } from "react";
import { EASE_OUT, leaves, settleBack } from "./back-swipe.ts";
import { reducedMotion } from "./motion.ts";
import { armTouches } from "./row-press.ts";

/** How far a finger moves before the card is its to pull. */
const TAKE = 8;
/** How far down or up a finger moves before it is scrolling. */
const SCROLL = 10;
/** The last stretch of the drag that the finger's speed is read from. */
const SPEED_MS = 100;

interface Drag {
	pointer: number;
	x: number;
	y: number;
	/** Once the card is the finger's. */
	taken: boolean;
	trail: { x: number; at: number }[];
}

const offset = (x: number) => `translate3d(${x}px, 0, 0)`;
const fade = (dx: number) => String(1 - Math.min(0.6, Math.abs(dx) / 300));

/**
 * A card follows a finger to either side, leaves when it is let go far or fast enough, and else
 * springs back. A finger that goes up or down first is scrolling and never moves it.
 */
export function useCardSwipe(away: (() => void) | undefined) {
	const drag = useRef<Drag>(undefined);
	/** The card was pulled: the click that follows the lift must not open it. */
	const pulled = useRef(false);
	const on = away !== undefined;
	useEffect(() => (on ? armTouches() : undefined), [on]);
	const rest = (card: HTMLElement) => {
		const last = drag.current;
		drag.current = undefined;
		if (!last?.taken) return;
		card.style.opacity = "";
		card.style.zIndex = "";
		settleBack(card, travelled(last));
	};
	return {
		/** Gives the card up, as when a hold opened its menu. */
		rest,
		onPointerDown(event: PointerEvent<HTMLElement>) {
			pulled.current = false;
			// A second finger is not a swipe any more.
			if (drag.current) return rest(event.currentTarget);
			if (!away || event.pointerType === "mouse" || !event.isPrimary) return;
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
			const card = event.currentTarget;
			const dx = event.clientX - held.x;
			if (!held.taken) {
				const down = Math.abs(event.clientY - held.y);
				if (down > SCROLL && down > Math.abs(dx)) {
					drag.current = undefined;
					return;
				}
				if (Math.abs(dx) < TAKE) return;
				held.taken = true;
				pulled.current = true;
				card.setPointerCapture?.(event.pointerId);
				// Over the papers it passes.
				card.style.zIndex = "1";
			}
			held.trail = [
				...held.trail.filter((one) => event.timeStamp - one.at <= SPEED_MS),
				{ x: event.clientX, at: event.timeStamp },
			];
			card.style.transform = offset(dx);
			card.style.opacity = fade(dx);
		},
		onPointerUp(event: PointerEvent<HTMLElement>) {
			const held = drag.current;
			if (!held || held.pointer !== event.pointerId) return;
			const card = event.currentTarget;
			const dx = travelled(held);
			const first = held.trail[0];
			const last = held.trail.at(-1);
			const moving =
				first && last && event.timeStamp - last.at <= SPEED_MS
					? (last.x - first.x) / Math.max(1, last.at - first.at)
					: 0;
			if (!held.taken || !away || !leaves(Math.abs(dx), Math.sign(dx) * moving))
				return rest(card);
			drag.current = undefined;
			fling(card, dx, away);
		},
		onPointerCancel(event: PointerEvent<HTMLElement>) {
			if (drag.current?.pointer === event.pointerId) rest(event.currentTarget);
		},
		onClickCapture(event: MouseEvent<HTMLElement>) {
			if (!pulled.current) return;
			pulled.current = false;
			event.preventDefault();
			event.stopPropagation();
		},
	};
}

const travelled = (drag: Drag) => (drag.trail.at(-1)?.x ?? drag.x) - drag.x;

/** The card goes on the way it was thrown, and is gone. */
function fling(card: HTMLElement, dx: number, then: () => void): void {
	if (reducedMotion() || typeof card.animate !== "function") {
		then();
		return;
	}
	const thrown = card.animate(
		[
			{ transform: offset(dx), opacity: fade(dx) },
			{ transform: offset(Math.sign(dx) * 420), opacity: 0 },
		],
		{ duration: 150, easing: EASE_OUT, fill: "forwards" },
	);
	thrown.finished.then(then, then);
}
