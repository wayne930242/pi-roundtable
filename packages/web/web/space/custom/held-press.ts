import { translate as t } from "../../lib/messages.ts";
import { remind } from "../../lib/toast.ts";

const AIM_MS = 500;
const FREEZE_MS = 3000;
const WINDOW_MS = 10000;
const rootOf = (box: Element) => box.closest("dialog, .space-scroll");

/** The hold and its budget belong to the scroll box, not to any one frame in it. */
const holds = new WeakMap<Element, (resize: boolean) => boolean>();
export function partMoved(box: Element, resize = false): boolean {
	const root = rootOf(box);
	if (!root) return true;
	const renew = holds.get(root);
	if (renew) return renew(resize);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let until = 0;
	let frozen = false;
	let intervals: { start: number; end: number }[] = [];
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

	const move = (resize: boolean) => {
		if (resize && frozen) return false;
		const now = performance.now();
		const end = now + AIM_MS;
		const start = end - WINDOW_MS;
		// Count the union, not the number of moves. During a new hold the rolling total
		// cannot decrease, so its end is the most expensive instant to admit.
		intervals = intervals.filter((one) => one.end > start);
		const spent = intervals.reduce(
			(sum, one) => sum + one.end - Math.max(start, one.start),
			0,
		);
		if (spent + end - Math.max(now, until) > FREEZE_MS) {
			if (resize) frozen = true;
			return false;
		}
		const last = intervals.at(-1);
		if (last && last.end >= now) last.end = end;
		else intervals.push({ start: now, end });
		until = end;
		root.setAttribute("data-aim", "");
		clearTimeout(timer);
		timer = setTimeout(() => root.removeAttribute("data-aim"), AIM_MS);
		return true;
	};
	holds.set(root, move);
	return move(resize);
}

/** Watch the position in the document, not where the person scrolled to. */
export function watchPlace(box: Element) {
	const root = rootOf(box);
	if (!root) return;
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
		partMoved(box);
	};
}
