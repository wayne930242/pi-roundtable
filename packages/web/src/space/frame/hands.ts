import type { HandAct } from "../frame-protocol.ts";
import type { Clock, FrameElement, PageWindow } from "./page.ts";

export const HAND_LIMITS = {
	/** How long after a press a part may still save by it. */
	pressMs: 1_000,
	/** How long after the part moved on the page a press is not taken for one that was aimed. */
	aimMs: 500,
	/** How long a word of the part's boot may take, after the focus went in. */
	lateMs: 300,
} as const;
/** Less than this is no move a finger would notice. */
const STILL_PX = 2;

export interface HandsOptions {
	frame: FrameElement;
	page: PageWindow;
	clock: Clock;
	/** The part took the focus from something on the page, and nobody led it there. */
	onTheft(): void;
}
export interface Hands {
	/** The boot saw this. */
	did(act: HandAct): void;
	/**
	 * Takes the last press for one write, whatever becomes of that. Answers why it is good for none:
	 * there was no press of its own, or the part had just moved under it.
	 */
	spend(vouched: boolean): "none" | "moved" | undefined;
	/** The page asks him something of its own, or is through: it then gives the focus back itself. */
	asking(open: boolean): void;
	stop(): void;
}

/** Every part on the page: the height of one moves the others. */
const standing = new Set<() => void>();
/** Called before a part gets another height. */
export function aboutToMove(): void {
	for (const mark of standing) mark();
}

/**
 * What a person does in one part. The page sees nothing of it: a frame of another origin only
 * tells it that something activated it, and a letter typed into it does that too. So the word
 * comes from the frame's boot, which runs before the code and keeps the name it signs with to
 * itself; the browser's own word, the focus, and the places on the page have to agree.
 */
export function watchHands({
	frame,
	page,
	clock,
	onTheft,
}: HandsOptions): Hands {
	let touched = Number.NEGATIVE_INFINITY;
	let tabbed = Number.NEGATIVE_INFINITY;
	let press: { at: number; moved: boolean } | undefined;
	/** Set while it is not known who led the focus into the frame. */
	let doubt: (() => void) | undefined;
	let asked = false;
	/** The focus may have followed an old press: no key counts until a new one. */
	let late = false;
	let landed: { moved: boolean } | undefined;
	let places: { until: number; top: number }[] = [];

	const top = () => frame.getBoundingClientRect().top;
	const mark = () => {
		const now = clock.now();
		places = places.filter(({ until }) => now - until < HAND_LIMITS.aimMs);
		places.push({ until: now, top: top() });
	};
	function moved(): boolean {
		const [now, here] = [clock.now(), top()];
		return places.some(
			(place) =>
				now - place.until < HAND_LIMITS.aimMs &&
				Math.abs(place.top - here) > STILL_PX,
		);
	}
	const focused = () => page.document.activeElement === frame;

	const onKey = ({ key }: { readonly key: string }) => {
		tabbed = key === "Tab" ? clock.now() : Number.NEGATIVE_INFINITY;
	};
	/** Something on the page lost the focus. Where it went is known only later. */
	const onLeave = ({ target }: { readonly target: unknown }) => {
		const left = clock.now();
		const led = asked || left - tabbed < HAND_LIMITS.pressMs;
		tabbed = Number.NEGATIVE_INFINITY;
		if (led) late = false;
		// From one frame to the next: the page sees neither the key nor the press.
		if (led || (target as { tagName?: string } | null)?.tagName === "IFRAME")
			return;
		doubt?.();
		const cancel = clock.after(HAND_LIMITS.lateMs, () => {
			doubt = undefined;
			if (focused() && left - touched > HAND_LIMITS.pressMs) onTheft();
		});
		doubt = cancel;
	};
	/** He is on the page again: what he did in the part before says nothing of what comes now. */
	const onPage = ({ target }: { readonly target: unknown }) => {
		if (target === frame) return;
		touched = Number.NEGATIVE_INFINITY;
		tabbed = Number.NEGATIVE_INFINITY;
		press = undefined;
	};
	page.addEventListener("keydown", onKey, true);
	page.addEventListener("focusin", onPage, true);
	page.addEventListener("pointerdown", onPage, true);
	page.addEventListener("focusout", onLeave, true);
	standing.add(mark);

	return {
		did(act) {
			const at = clock.now();
			if (act === "key") {
				// Else a key meant for the page would do.
				if (!late && (!doubt || at - touched < HAND_LIMITS.pressMs))
					press = { at, moved: false };
				return;
			}
			touched = at;
			if (act !== "up") late = act === "late";
			if (late) landed = undefined;
			else if (act === "down") landed = { moved: moved() };
			else {
				press = { at, moved: landed?.moved ?? true };
				landed = undefined;
			}
		},
		spend(vouched) {
			const spent = press;
			press = undefined;
			if (
				!spent ||
				!vouched ||
				clock.now() - spent.at >= HAND_LIMITS.pressMs ||
				page.navigator.userActivation?.isActive !== true ||
				!focused()
			)
				return "none";
			return spent.moved ? "moved" : undefined;
		},
		asking(open) {
			asked = open;
			// As good as a Tab: the next step of the focus may lead into the frame.
			if (!open) tabbed = clock.now();
		},
		stop() {
			doubt?.();
			doubt = undefined;
			standing.delete(mark);
			page.removeEventListener("keydown", onKey, true);
			page.removeEventListener("focusin", onPage, true);
			page.removeEventListener("pointerdown", onPage, true);
			page.removeEventListener("focusout", onLeave, true);
		},
	};
}
