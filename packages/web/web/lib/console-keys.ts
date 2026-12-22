import { useEffect, useRef } from "react";
import { onScreen } from "./pane.ts";
import { navigate } from "./router.ts";
import { isSearchKey } from "./search-key.ts";
import type { useWorkNavigation } from "./work-return.ts";

/** The console's keys: the search one at once, and the others once their part has loaded. */
export function useConsoleKeys(
	enabled: boolean,
	gated: boolean,
	work: ReturnType<typeof useWorkNavigation>,
	togglePalette: () => void,
): void {
	const toggle = useRef(togglePalette);
	toggle.current = togglePalette;
	// Ctrl+K or ⌘K follows the active workspace's search, including its drawer.
	useEffect(() => {
		if (!enabled) return;
		const onKey = (event: KeyboardEvent) => {
			if (isSearchKey(event)) {
				event.preventDefault();
				if (work && !work.shared) {
					if (document.querySelector("dialog[open]")) return;
					const input = onScreen(".work-index input");
					if (input) return input.focus();
					work.memory.board.search = true;
					work.memory.board.changed.emit();
					return navigate("tasks");
				}
				toggle.current();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [enabled, work]);

	// The other shortcuts (room switching, the help sheet, Esc) are a part of their own that loads after the first paint.
	const shortcuts = enabled && !gated;
	useEffect(() => {
		if (!shortcuts) return;
		let stop: (() => void) | undefined;
		let gone = false;
		import("./shortcuts.ts")
			.then((module) => {
				if (!gone) stop = module.startShortcuts();
			})
			.catch((failure: unknown) =>
				console.warn("the keyboard shortcuts failed to load", failure),
			);
		return () => {
			gone = true;
			stop?.();
		};
	}, [shortcuts]);
}
