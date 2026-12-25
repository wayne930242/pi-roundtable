/** As long as a part refuses a press after it moved itself. */
const AIM_MS = 500;

/**
 * A part sets its own height, twenty times a second if it likes, and so moves what stands below it.
 * A press that lands there just after was meant for something else, so it does nothing.
 */
let moved: { box: Element; at: number } | undefined;
let early = false;
let parts = 0;

export function partMoved(box: Element): void {
	moved = { box, at: performance.now() };
}
const isMoved = (target: EventTarget | null) =>
	moved !== undefined &&
	performance.now() - moved.at < AIM_MS &&
	target instanceof Node &&
	!!moved.box.closest("dialog, .space-scroll")?.contains(target) &&
	!!(
		moved.box.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING
	);
const onDown = ({ target }: Event) => {
	early = isMoved(target);
};
const onClick = (event: MouseEvent) => {
	const held = early || isMoved(event.target);
	early = false;
	// A key and a reader of the screen name what they press.
	if (!held || !event.detail) return;
	event.preventDefault();
	event.stopPropagation();
};

/** Watches the page for as long as a part stands on it. */
export function holdPresses(): () => void {
	parts += 1;
	if (parts === 1) {
		window.addEventListener("pointerdown", onDown, true);
		window.addEventListener("click", onClick, true);
	}
	return () => {
		parts -= 1;
		if (parts) return;
		window.removeEventListener("pointerdown", onDown, true);
		window.removeEventListener("click", onClick, true);
		moved = undefined;
	};
}
