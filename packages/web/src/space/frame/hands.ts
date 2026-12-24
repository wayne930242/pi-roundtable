import type { HandAct } from "../frame-protocol.ts";
import type { Clock, FrameElement, PageWindow } from "./page.ts";

export const HAND_LIMITS = {
	/** How long after a press a part may still save by it. */
	pressMs: 1_000,
	/** How long after the part moved on the page a press is not taken for one that was aimed. */
	aimMs: 500,
	/** How long a word of the part's boot may take, after the focus went in. */
	lateMs: 300,
	/** How long after a key on the page his next one is still meant for it. */
	typedMs: 2_000,
} as const;
/** Less than this is no move a finger would notice. */
const STILL_PX = 2;
/** Keys that write nothing by themselves; a reader of the screen is commanded by them. */
const SILENT = ["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock"];

export interface HandsOptions {
	frame: FrameElement;
	page: PageWindow;
	clock: Clock;
	/** The part took the focus from him while he typed on the page. */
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

interface Standing {
	/** Remembers where the part stands before something moves it. */
	mark(): void;
	/** The boot of another part saw him there. */
	elsewhere(act: HandAct): void;
}
/** Every part on the page: the height of one moves the others, and he is in one at a time. */
const standing = new Set<Standing>();
/** Called before a part gets another height. */
export function aboutToMove(): void {
	for (const part of standing) part.mark();
}

const isFrame = (target: unknown) =>
	(target as { tagName?: string } | null)?.tagName === "IFRAME";

/**
 * What a person does in one part. The page sees nothing of it: a frame of another origin only
 * tells it that something activated it, and a letter typed into it does that too. So the word
 * comes from the frame's boot, which runs before the code and keeps the name it signs with to
 * itself; the browser's own word, the focus, and the places on the page have to agree.
 *
 * The code can take the focus in ways nobody has listed in full, and what he types for the page
 * then lands in the part. This is the rule for that, whole:
 *
 * 1. He is in the part from the moment he presses in it, or a Tab leads the focus there: one on
 *    the page, one that leaves another part, or the page's own way back after a question.
 * 2. He is no longer in it when he presses, types or gets a focus on the page, when the boot of
 *    another part sees him there, or when a Tab leaves this one. In the beginning he is not in it.
 * 3. A pointer that went down and up in the part is a press. So is a `click` that neither a pointer
 *    nor a key explains: a reader of the screen makes it, which moves the focus as it likes. It
 *    names what it presses, so neither the focus nor the place counts for it.
 * 4. Enter or Space is a press only while he is in the part, and never while the page asks him
 *    something. So whoever moved the focus there by a reader alone presses once by it before the
 *    keys count.
 * 5. The focus that comes in is theft, and ends the part, only if he typed on the page just before
 *    and neither a Tab nor a press in the part explains it. Without that, a reader may have moved
 *    it; by 4 the part gains nothing by it.
 */
export function watchHands({
	frame,
	page,
	clock,
	onTheft,
}: HandsOptions): Hands {
	const NEVER = Number.NEGATIVE_INFINITY;
	/** When he last pressed in the part, and typed on the page. */
	let touched = NEVER;
	let typed = NEVER;
	/** Whether he is in the part. */
	let inside = false;
	/** Set while a Tab is on its way, and it is not known where to. */
	let tabbing: { cancel(): void } | undefined;
	let press: { at: number; moved: boolean; aimed: boolean } | undefined;
	/** Set while it is not known who led the focus into the frame. */
	let doubt: (() => void) | undefined;
	let asked = false;
	let landed: { moved: boolean } | undefined;
	let places: { until: number; top: number }[] = [];

	const top = () => frame.getBoundingClientRect().top;
	function moved(): boolean {
		const [now, here] = [clock.now(), top()];
		return places.some(
			(place) =>
				now - place.until < HAND_LIMITS.aimMs &&
				Math.abs(place.top - here) > STILL_PX,
		);
	}
	const focused = () => page.document.activeElement === frame;

	function away(): void {
		inside = false;
		touched = NEVER;
		press = undefined;
		tabbing?.cancel();
		tabbing = undefined;
	}
	/** The next step of the focus may lead into the frame; soon it is known whether it did. */
	function lead(): void {
		tabbing?.cancel();
		const timers = [
			// A Tab on the page has done its work by now: in another part, it is that one's.
			clock.after(0, () => {
				if (!focused() && isFrame(page.document.activeElement)) away();
			}),
			clock.after(HAND_LIMITS.lateMs, () => {
				tabbing = undefined;
				if (focused()) inside = true;
			}),
		];
		tabbing = {
			cancel: () => {
				for (const cancel of timers) cancel();
			},
		};
	}
	const here: Standing = {
		mark() {
			const now = clock.now();
			places = places.filter(({ until }) => now - until < HAND_LIMITS.aimMs);
			places.push({ until: now, top: top() });
		},
		elsewhere(act) {
			away();
			if (act === "tab") lead();
		},
	};

	const onKey = ({ key }: { readonly key: string }) => {
		away();
		if (key === "Tab") lead();
		else if (!SILENT.includes(key)) typed = clock.now();
	};
	/** Something on the page lost the focus. Where it went is known only later. */
	const onLeave = ({ target }: { readonly target: unknown }) => {
		const left = clock.now();
		if (asked || tabbing || isFrame(target)) return;
		if (left - typed >= HAND_LIMITS.typedMs) return;
		doubt?.();
		doubt = clock.after(HAND_LIMITS.lateMs, () => {
			doubt = undefined;
			if (focused() && left - touched > HAND_LIMITS.pressMs) onTheft();
		});
	};
	/** He is on the page again: what he did in the part before says nothing of what comes now. */
	const onPage = ({ target }: { readonly target: unknown }) => {
		if (target !== frame) away();
	};
	page.addEventListener("keydown", onKey, true);
	page.addEventListener("focusin", onPage, true);
	page.addEventListener("pointerdown", onPage, true);
	page.addEventListener("focusout", onLeave, true);
	standing.add(here);

	return {
		did(act) {
			for (const other of standing) if (other !== here) other.elsewhere(act);
			const at = clock.now();
			if (act === "tab") {
				away();
				return;
			}
			if (act === "key") {
				if (!asked && (inside || (tabbing && focused())))
					press = { at, moved: false, aimed: true };
				return;
			}
			touched = at;
			if (act === "click") {
				inside = true;
				if (!asked) press = { at, moved: false, aimed: false };
			} else if (act === "up") {
				if (landed && !asked) press = { at, ...landed, aimed: true };
				landed = undefined;
			} else {
				// True, but long over: it says nothing of where he is now.
				inside = act === "down";
				landed = inside ? { moved: moved() } : undefined;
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
				(spent.aimed && !focused())
			)
				return "none";
			return spent.moved ? "moved" : undefined;
		},
		asking(open) {
			asked = open;
			away();
			if (!open) lead();
		},
		stop() {
			doubt?.();
			doubt = undefined;
			tabbing?.cancel();
			tabbing = undefined;
			standing.delete(here);
			page.removeEventListener("keydown", onKey, true);
			page.removeEventListener("focusin", onPage, true);
			page.removeEventListener("pointerdown", onPage, true);
			page.removeEventListener("focusout", onLeave, true);
		},
	};
}
