import { useLayoutEffect, useRef, useState } from "react";

/**
 * What was written freely, in a cell. A phone's table cuts it after some lines (`.space-note`). `whole`:
 * a press on the row shows all of it somewhere else; without that a press here opens it out.
 */
export function NoteCell({ text, whole }: { text: string; whole: boolean }) {
	const note = useRef<HTMLSpanElement>(null);
	const [cut, setCut] = useState(false);
	const [open, setOpen] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another text has another height, and the button puts another element here
	useLayoutEffect(() => {
		const box = note.current;
		// Opened out it is not cut, and it still has to fold again.
		if (!box || whole || open) return;
		const look = () => setCut(box.scrollHeight > box.clientHeight + 1);
		look();
		const sizes = new ResizeObserver(look);
		sizes.observe(box);
		return () => sizes.disconnect();
	}, [text, whole, open, cut]);
	const words = (
		<span ref={note} className="space-note" data-open={open || undefined}>
			{text}
		</span>
	);
	if (!cut || whole) return words;
	return (
		<button
			type="button"
			className="space-unfold"
			aria-expanded={open}
			onClick={() => setOpen(!open)}
		>
			{words}
		</button>
	);
}
