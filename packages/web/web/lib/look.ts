import type { CharacterLook } from "pi-roundtable/characters";
import { PAGE_LOOKS, type PageLook } from "../../src/page-colors.ts";
import { signal } from "./signal.ts";
import { paintThemeColor, useTheme } from "./theme.ts";

export type { PageLook };

const KEY = "rt-look";
/** The host's look when the device picked its own. */
const HOST_KEY = "rt-look-host";

const { emit, use } = signal();
/** What the host chose; a device's own pick wins over it. */
let fallback: PageLook = "modern";
let stored: PageLook | undefined = read();
let current: PageLook = stored ?? fallback;

function read(): PageLook | undefined {
	try {
		const value = localStorage.getItem(KEY);
		// A host that turned to vellum is another page than the one an older pick was made for.
		if (fallback === "vellum" && localStorage.getItem(HOST_KEY) !== "vellum")
			return undefined;
		return PAGE_LOOKS.find((look) => look === value);
	} catch {
		// Storage can be off (private mode); the host's look then decides.
		return undefined;
	}
}

function apply(): void {
	current = stored ?? fallback;
	// `data-look` is what the stylesheets read; the Camelot theme keys on it.
	document.documentElement.dataset.look = current;
	paintThemeColor();
	emit();
}

/** Puts the look on the page: the device's own pick if it has one, else the host's. Called once the config is in. */
export function initLook(hostLook: PageLook | undefined): void {
	fallback = hostLook ?? "modern";
	stored = read();
	apply();
}

/** Picks a look for this device; `undefined` goes back to the host's. */
export function setLook(next: PageLook | undefined): void {
	stored = next;
	try {
		if (next) {
			localStorage.setItem(KEY, next);
			localStorage.setItem(HOST_KEY, fallback);
		} else {
			localStorage.removeItem(KEY);
			localStorage.removeItem(HOST_KEY);
		}
	} catch {
		// The choice then lasts until the page closes.
	}
	apply();
}

/** The look the page shows now. */
export function useLook(): PageLook {
	return use(() => current);
}

/** Which of the two sets of drawings a look wears; vellum has none of its own. */
export const artOf = (look: PageLook): "modern" | "camelot" =>
	look === "modern" ? "modern" : "camelot";

/** The character look for a page look and a color scheme. */
export const characterLookOf = (
	look: PageLook,
	scheme: "light" | "dark",
): CharacterLook => `${artOf(look)}-${scheme}`;

/** What a character needs to draw itself on this page, from the look and the scheme. */
export function useCharacterStyle(): {
	look: CharacterLook;
	scheme: "light" | "dark";
} {
	const look = useLook();
	const { resolved } = useTheme();
	return {
		look: characterLookOf(look, resolved),
		scheme: resolved,
	};
}
