import { type RefObject, useEffect } from "react";

/**
 * Grows a message box with its text up to `max` pixels, then lets it scroll. Below that it never
 * scrolls: scrollHeight is a whole number of pixels while the box's padding is not, so a box set to
 * it can be a fraction short of its text, and a desktop browser that always draws scrollbars would
 * draw one.
 */
export function useGrowing(
	area: RefObject<HTMLTextAreaElement | null>,
	text: string,
	max: number,
): void {
	// biome-ignore lint/correctness/useExhaustiveDependencies: the text is what changes the height
	useEffect(() => {
		const element = area.current;
		if (!element) return;
		element.style.height = "auto";
		const full = element.scrollHeight;
		element.style.height = `${Math.min(full, max)}px`;
		element.style.overflowY = full > max ? "auto" : "hidden";
	}, [area, text, max]);
}
