import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { NoteDesk } from "../lib/note-desk.ts";
import { reveal } from "../lib/note-glide.ts";

// What the cards of the notes in a conversation share: their quiet buttons, and where the keyboard goes.

/** A button of the quiet row under a card. `mark` is how the keyboard finds it again. */
export function Quiet({
	mark,
	busy,
	press,
	children,
}: {
	mark?: "undo" | "again" | "diff";
	busy?: boolean | undefined;
	press(): void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			{...(mark && { [`data-${mark}`]: "" })}
			aria-disabled={busy || undefined}
			onClick={() => {
				if (!busy) press();
			}}
		>
			{children}
		</button>
	);
}

/** Puts the keyboard where the last press said, unless the person is somewhere else by now. */
export function useFocus(desk: NoteDesk, card: string) {
	const slot = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const node = slot.current;
		const { focus } = desk;
		if (!node || focus?.card !== card) return;
		desk.focus = undefined;
		const now = document.activeElement;
		if (
			now &&
			now !== document.body &&
			!node.contains(now) &&
			// The page the person comes back from.
			!now.closest("[inert]")
		)
			return;
		(
			node.querySelector<HTMLElement>(focus.to) ??
			node.querySelector<HTMLElement>("button")
		)?.focus({ preventScroll: true });
		// The conversation first takes its own place again.
		queueMicrotask(() => reveal(node));
	});
	return slot;
}
