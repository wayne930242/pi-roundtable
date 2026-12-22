import { signal } from "./signal.ts";

// Whether the notebook stands beside the conversation, which each device keeps for itself.

const KEY = "rt-pocket-panel";
const { emit, use } = signal();
/** For a browser that keeps nothing. */
let held = false;

const read = (): boolean => {
	try {
		return localStorage.getItem(KEY) === "1";
	} catch {
		return held;
	}
};

export const usePocketPanel = (): boolean => use(read);

export function showPocketPanel(open: boolean): void {
	held = open;
	try {
		if (open) localStorage.setItem(KEY, "1");
		else localStorage.removeItem(KEY);
	} catch {
		// It is remembered until the page closes.
	}
	emit();
}
