/** How much of the height an on-screen keyboard takes at the least, in pixels; a browser's own bars take less. */
const KEYS = 120;

const typing = (element: Element | null) =>
	!!element?.matches("input, textarea, [contenteditable]");

/**
 * Says on the root that the on-screen keyboard was put away over a field that kept the focus, as
 * Android's back gesture leaves it: `data-keys="away"`, until the keyboard rises or the focus moves.
 * What makes room for the keyboard while a field has the focus comes back then. Without a sign of
 * the keyboard, as with one on a desk, nothing is said.
 */
export function watchScreenKeys(): {
	/** The visible area has this size now. */
	sized(width: number, height: number): void;
	stop(): void;
} {
	const root = document.documentElement;
	let across = 0;
	let tall = 0;
	let up = false;
	const say = (away: boolean) => {
		if (away) root.dataset.keys = "away";
		else delete root.dataset.keys;
	};
	const moved = () => say(false);
	document.addEventListener("focusin", moved);
	document.addEventListener("focusout", moved);
	return {
		sized(width, height) {
			// A turned phone has another full height, which shows once the keyboard is gone.
			if (width !== across) {
				across = width;
				tall = height;
				return;
			}
			tall = Math.max(tall, height);
			const now = tall - height >= KEYS;
			if (now) say(false);
			else if (up && typing(document.activeElement)) say(true);
			up = now;
		},
		stop() {
			document.removeEventListener("focusin", moved);
			document.removeEventListener("focusout", moved);
			say(false);
		},
	};
}
