import type { HandAct } from "../frame-protocol.ts";
import type { Clock, FrameElement, KeyPress, PageWindow } from "./page.ts";

export const HAND_LIMITS = {
	/** How long after a press a part may still save by it. */
	pressMs: 1_000,
	/** How long after the part moved on the page a press is not taken for one that was aimed. */
	aimMs: 500,
	/** How long a word of the part's boot may take, after the focus went in. */
	lateMs: 300,
	/** How long after a key on the page, or a press on a field, his next key is still meant for it. */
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
	/**
	 * The page asks him something of its own, or is through. By then its sheet is closed, and the
	 * focus is back in the part or nowhere: the page puts it in no field of its own, else he has to
	 * press in the part before a key counts there again.
	 */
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

interface Target {
	readonly tagName?: string;
	readonly isContentEditable?: boolean;
}
const tagOf = (target: unknown) => (target as Target | null)?.tagName;
const isFrame = (target: unknown) => tagOf(target) === "IFRAME";
const isField = (target: unknown) =>
	["INPUT", "TEXTAREA", "SELECT"].includes(tagOf(target) ?? "") ||
	(target as Target | null)?.isContentEditable === true;
/** The focus of a page in which nothing has it. */
const isGround = (target: unknown) =>
	!target || ["BODY", "HTML"].includes(tagOf(target) ?? "");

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
 *    the page, one that leaves another part, or the page's own way back after a question. It leads
 *    nowhere if the page took it for itself, or if something on the page has the focus by then.
 * 2. He is no longer in it when he presses, types or gets a focus on the page, when the boot of
 *    another part sees him there, or when a Tab leaves this one. In the beginning he is not in it.
 * 3. A pointer that went down and up in the part is a press. So is a `click` that neither a pointer
 *    nor a key explains: a reader of the screen makes it, which moves the focus as it likes. It
 *    names what it presses, so neither the focus nor the place counts for it.
 * 4. Enter or Space is a press only while he is in the part, and never while the page asks him
 *    something. So whoever moved the focus there by a reader alone presses once by it before the
 *    keys count.
 * 5. The focus that comes in is theft, and ends the part, only if neither a Tab nor a press in the
 *    part explains it, and just before he typed on the page, pressed something that gave a field
 *    the focus, or was at work in another part, whose boot tells that it lost him. Without that, a
 *    reader may have moved it; by 4 the part gains nothing by it.
 */
export function watchHands({
	frame,
	page,
	clock,
	onTheft,
}: HandsOptions): Hands {
	const NEVER = Number.NEGATIVE_INFINITY;
	/** When he last pressed in the part, and typed and pressed on the page. */
	let touched = NEVER;
	let typed = NEVER;
	let pressed = NEVER;
	/** Whether he is in the part. */
	let inside = false;
	/** Set while a Tab is on its way, and it is not known where to. One of the page's own has a key. */
	let tabbing: { stop(): void; readonly key?: KeyPress } | undefined;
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
	/** Something on the page has the focus, and no part. */
	const held = () => {
		const { activeElement } = page.document;
		return !isGround(activeElement) && !isFrame(activeElement);
	};
	const leads = () => !!tabbing && !tabbing.key?.defaultPrevented;

	function away(): void {
		inside = false;
		touched = NEVER;
		press = undefined;
		tabbing?.stop();
		tabbing = undefined;
	}
	/** The next step of the focus may lead into the frame; soon it is known whether it did. */
	function lead(key?: KeyPress): void {
		tabbing?.stop();
		const stop = clock.after(HAND_LIMITS.lateMs, () => {
			if (leads() && focused()) inside = true;
			tabbing = undefined;
		});
		tabbing = { stop, ...(key && { key }) };
	}
	/** He was at work elsewhere just now. If the part has the focus soon, and not by him, it took it. */
	function suspect(): void {
		const left = clock.now();
		doubt?.();
		doubt = clock.after(HAND_LIMITS.lateMs, () => {
			doubt = undefined;
			if (focused() && left - touched > HAND_LIMITS.pressMs) onTheft();
		});
	}
	const here: Standing = {
		mark() {
			const now = clock.now();
			places = places.filter(({ until }) => now - until < HAND_LIMITS.aimMs);
			places.push({ until: now, top: top() });
		},
		elsewhere(act) {
			// The word may come after that of his press here, so it says nothing of where he is.
			if (act === "lost") {
				if (!asked) suspect();
				return;
			}
			away();
			if (act === "tab" && !held()) lead();
		},
	};

	const onKey = (event: KeyPress) => {
		away();
		if (event.key === "Tab") {
			lead(event);
			// The browser has moved the focus by then: what stands elsewhere is not on its way here.
			clock.after(0, () => {
				if (!focused() && !isGround(page.document.activeElement)) away();
			});
		} else if (!SILENT.includes(event.key)) typed = clock.now();
	};
	/** Something on the page lost the focus. Where it went is known only later. */
	const onLeave = ({ target }: { readonly target: unknown }) => {
		if (asked || leads() || isFrame(target)) return;
		// Whatever he pressed, such as the words beside a field: he means to type if a field has it.
		const last = isField(target) ? Math.max(typed, pressed) : typed;
		if (clock.now() - last < HAND_LIMITS.typedMs) suspect();
	};
	/** He is on the page again: what he did in the part before says nothing of what comes now. */
	const onPage = ({ target }: { readonly target: unknown }) => {
		if (target !== frame) away();
	};
	const onPress = (event: { readonly target: unknown }) => {
		onPage(event);
		if (event.target !== frame) pressed = clock.now();
	};
	page.addEventListener("keydown", onKey, true);
	page.addEventListener("focusin", onPage, true);
	page.addEventListener("pointerdown", onPress, true);
	page.addEventListener("focusout", onLeave, true);
	standing.add(here);

	return {
		did(act) {
			for (const other of standing) if (other !== here) other.elsewhere(act);
			const at = clock.now();
			if (act === "lost") return;
			if (act === "tab") {
				away();
				return;
			}
			if (act === "key") {
				if (!asked && (inside || (leads() && focused())))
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
			// What he typed and pressed there was no word for the page.
			typed = NEVER;
			pressed = NEVER;
			// The browser gives the focus back to the part, or to nothing. Once the page has put it in
			// a field of its own he is there, and whatever takes it into the part is not his way back.
			if (!open && !held()) lead();
		},
		stop() {
			doubt?.();
			doubt = undefined;
			tabbing?.stop();
			tabbing = undefined;
			standing.delete(here);
			page.removeEventListener("keydown", onKey, true);
			page.removeEventListener("focusin", onPage, true);
			page.removeEventListener("pointerdown", onPress, true);
			page.removeEventListener("focusout", onLeave, true);
		},
	};
}
