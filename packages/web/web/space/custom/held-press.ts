import { translate as t } from "../../lib/messages.ts";
import { toast } from "../../lib/toast.ts";

const AIM_MS = 500;
const FREEZE_MS = 3000;
const rootOf = (box: Element) => box.closest("dialog, .space-scroll");

/** The hold belongs to the scroll box. It outlives even the last frame in it. */
const holds = new WeakMap<Element, () => void>();
export function partMoved(box: Element): void {
	const root = rootOf(box);
	if (!root) return;
	const renew = holds.get(root);
	if (renew) {
		renew();
		return;
	}
	let timer: ReturnType<typeof setTimeout>;
	let early = false;
	let held = true;
	const down = (event: Event) => {
		early = held;
		if (!held) return clear();
		event.preventDefault();
		event.stopPropagation();
	};
	const click = (event: Event) => {
		if (!(event as MouseEvent).detail) return;
		if (held || early) {
			event.preventDefault();
			event.stopPropagation();
			toast(t("This page has just changed. Press again."));
		}
		early = false;
		if (!held) clear();
	};
	const clear = () => {
		root.removeEventListener("pointerdown", down, true);
		root.removeEventListener("click", click, true);
		holds.delete(root);
	};
	const move = () => {
		held = true;
		// The page cannot capture events inside an opaque frame. Hit its box instead.
		root.setAttribute("data-aim", "");
		clearTimeout(timer);
		timer = setTimeout(() => {
			root.removeAttribute("data-aim");
			held = false;
			if (!early) clear();
		}, AIM_MS);
	};
	holds.set(root, move);
	root.addEventListener("pointerdown", down, true);
	root.addEventListener("click", click, true);
	move();
}

/** One stream of changes cannot keep everybody else from using the page. */
export function heightLimit() {
	let last = -Infinity,
		since = 0,
		frozen = false;
	return () => {
		const now = performance.now();
		if (now - last >= AIM_MS) since = now;
		last = now;
		if (now - since >= FREEZE_MS) frozen = true;
		return !frozen;
	};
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
