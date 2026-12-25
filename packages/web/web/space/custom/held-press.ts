import { translate as t } from "../../lib/messages.ts";
import { remind } from "../../lib/toast.ts";

const AIM_MS = 500;
const FREEZE_MS = 3000;
const WINDOW_MS = 10000;
const rootOf = (box: Element) => box.closest("dialog, .space-scroll");

/** The hold and its budget belong to the scroll box, not to any one frame in it. */
type Move = "height" | "layout" | "end";
const holds = new WeakMap<Element, (cause: Move) => boolean>();
export function partMoved(box: Element, cause: Move = "layout"): boolean {
	const root = rootOf(box);
	return root ? holdFor(root)(cause) : true;
}

function holdFor(root: Element) {
	const renew = holds.get(root);
	if (renew) return renew;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let until = 0;
	let frozen = false;
	const all = rollingHold();
	const heights = rollingHold();
	let lastLayout = -Infinity;
	const early = new Set<number>();
	const stop = (event: Event) => {
		event.preventDefault();
		event.stopPropagation();
		remind(t("This page has just changed. Press again."));
	};
	root.addEventListener(
		"pointerdown",
		(event) => {
			const id = (event as PointerEvent).pointerId;
			early.delete(id);
			// At the boundary Chromium can still deliver the down to the outer iframe element
			// and the up inside its document. There will be no click here to explain it.
			if (
				performance.now() >= until &&
				!(
					event.target instanceof HTMLIFrameElement &&
					event.target.closest(".space-custom")
				)
			)
				return;
			early.add(id);
			stop(event);
		},
		true,
	);
	root.addEventListener(
		"pointercancel",
		(event) => early.delete((event as PointerEvent).pointerId),
		true,
	);
	root.addEventListener(
		"click",
		(event) => {
			if (!(event as MouseEvent).detail) return;
			if (
				early.delete((event as PointerEvent).pointerId) ||
				performance.now() < until
			)
				stop(event);
		},
		true,
	);

	const move = (cause: Move) => {
		// Integer milliseconds keep five disjoint 500 ms holds exactly at the cap.
		const now = Math.ceil(performance.now());
		if (cause === "layout") {
			// Many animation frames of one window resize are a single move.
			const continuing = now - lastLayout < AIM_MS;
			lastLayout = now;
			if (continuing || now < until) return true;
		}
		if (
			cause === "height" &&
			(frozen || heights.cost(now) > FREEZE_MS - AIM_MS)
		) {
			frozen = true;
			return false;
		}
		// A layout hold can defer, but never permanently freeze, a requested height.
		if (all.cost(now) > FREEZE_MS - (cause === "end" ? 0 : AIM_MS))
			return false;
		if (cause === "height") heights.add(now);
		all.add(now);
		until = now + AIM_MS;
		root.setAttribute("data-aim", "");
		clearTimeout(timer);
		timer = setTimeout(() => root.removeAttribute("data-aim"), AIM_MS);
		return true;
	};
	holds.set(root, move);
	return move;
}

/** Count the union. During a new hold the rolling total cannot decrease, so
 * its end is the most expensive instant to admit. */
function rollingHold() {
	let intervals: { start: number; end: number }[] = [];
	return {
		cost(now: number) {
			const start = now + AIM_MS - WINDOW_MS;
			intervals = intervals.filter((one) => one.end > start);
			return (
				AIM_MS +
				intervals.reduce(
					(sum, one) =>
						sum + Math.min(one.end, now) - Math.max(start, one.start),
					0,
				)
			);
		},
		add(now: number) {
			const end = now + AIM_MS;
			const last = intervals.at(-1);
			if (last && last.end >= now) last.end = end;
			else intervals.push({ start: now, end });
		},
	};
}

/** Watch the position in the document, not where the person scrolled to. */
export function watchPlace(box: Element) {
	const root = rootOf(box);
	if (!root) return;
	// A scroll can split a press across the frame boundary even before any resize.
	// Install the listener now without starting a hold or spending its budget.
	holdFor(root);
	const place = () => {
		const rect = box.getBoundingClientRect(),
			outer = root.getBoundingClientRect();
		return [
			rect.left - outer.left + root.scrollLeft,
			rect.top - outer.top + root.scrollTop,
			rect.width,
			rect.height,
		];
	};
	let before = place();
	const check = () => {
		const next = place();
		if (next.some((value, i) => Math.abs(value - (before[i] ?? 0)) >= 1))
			partMoved(box);
		before = next;
		frame = window.requestAnimationFrame(check);
	};
	let frame = window.requestAnimationFrame(check);
	return () => {
		window.cancelAnimationFrame(frame);
		partMoved(box, "end");
	};
}
