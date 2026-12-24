import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { useSpace } from "../space-context.ts";

/**
 * Keeps the focus in a part whose control goes, or is off, while its press is under way: the part
 * itself has it meanwhile, and the control again once it can be pressed. Someone who went elsewhere
 * is not called back.
 */
export function KeptFocus({
	part,
}: {
	part: RefObject<HTMLElement | null>;
}): null {
	useSpace();
	/** The control he was at last, for as long as he did not leave it himself. */
	const held = useRef<Element | null>(null);
	useEffect(() => {
		const node = part.current;
		const take = ({ target }: FocusEvent) => {
			if (target !== node) held.current = target as Element;
		};
		const leave = ({ target }: FocusEvent) => {
			if (target === node) held.current = null;
			// Some browsers tell of it before they take the control away, others not at all: only once
			// that is over does it show whether he left the control, or it went.
			else
				queueMicrotask(() => {
					if (held.current === target && usable(target as Element))
						held.current = null;
				});
		};
		node?.addEventListener("focusin", take);
		node?.addEventListener("focusout", leave);
		return () => {
			node?.removeEventListener("focusin", take);
			node?.removeEventListener("focusout", leave);
		};
	}, [part]);
	useLayoutEffect(() => {
		const { current: control } = held;
		const { current: node } = part;
		const { activeElement: at, body } = document;
		if (!control || !node) return;
		if (at && at !== body && at !== node && at !== control) return;
		if (!usable(control)) {
			node.tabIndex = -1;
			node.focus({ preventScroll: true });
			if (!control.isConnected) held.current = null;
		} else if (at === node)
			(control as HTMLElement).focus({ preventScroll: true });
	});
	return null;
}

const usable = (control: Element) =>
	control.isConnected && !control.matches(":disabled");
