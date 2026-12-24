/**
 * Tells the page what a person did in the frame, which the page cannot see: a pointer that went
 * down or up, and Enter or Space on a control. A letter activates a frame like a press does, so the
 * browser's own word for it is not enough. `document.ts` puts this text beside `boot.js`, which
 * calls it before any of the part's own code, so its listeners are the first to hear of an event.
 *
 * Each word is signed. The code must neither read the name nor get an event of its own making, or
 * one that is long over, through. So what leaves is text made of plain strings, and nothing the
 * code could have changed is asked for it.
 */
// biome-ignore lint/correctness/noUnusedVariables: boot.js calls it, as text
function tellHands({ apply, getter, isElement, nameOf, now }, sendText) {
	const { composedPath } = Event.prototype;
	const stampOf = getter(Event, "timeStamp");
	const keyOf = getter(KeyboardEvent, "key");
	const repeats = getter(KeyboardEvent, "repeat");
	const isComposing = getter(KeyboardEvent, "isComposing");
	const typeOf = getter(HTMLInputElement, "type");
	const isEditable = getter(HTMLElement, "isContentEditable");
	/** An event older than this waited for the code to pause, and says nothing of now. */
	const FRESH_MS = 500;
	/** The kinds of `<input>` that Space presses; in all others it is a letter. */
	const pressed = Object.create(null);
	for (const type of [
		"button",
		"checkbox",
		"color",
		"file",
		"image",
		"radio",
		"reset",
		"submit",
	])
		pressed[type] = true;

	let hand = "";
	/** `late` is said instead of `act` when the event is old; without it nothing is. */
	const did = (event, act, late) => {
		const word = now() - stampOf(event) < FRESH_MS ? act : late;
		if (hand && event.isTrusted && word)
			sendText(`{"t":"hand","hand":"${hand}","did":"${word}"}`);
	};
	/** Whether this key presses something, and is no letter or line on its way into a text. */
	const presses = (key, event) => {
		const target = apply(composedPath, event, [])[0];
		try {
			if (!isElement(target)) return false;
		} catch {
			return false;
		}
		const name = nameOf(target);
		if (name === "body" || name === "html" || name === "textarea") return false;
		if (name === "input") return key === "Enter" || !!pressed[typeOf(target)];
		try {
			return !isEditable(target);
		} catch {
			// An element of a drawing, which takes no text.
			return true;
		}
	};
	const listen = (type, listener) =>
		window.addEventListener(type, listener, true);
	listen("pointerdown", (event) => did(event, "down", "late"));
	listen("pointerup", (event) => did(event, "up"));
	let spaced = false;
	listen("keydown", (event) => {
		if (!event.isTrusted || repeats(event) || isComposing(event)) return;
		const key = keyOf(event);
		spaced = key === " " && presses(key, event);
		if (key === "Enter" && presses(key, event)) did(event, "key");
	});
	// Space presses a control when it is let go.
	listen("keyup", (event) => {
		if (!event.isTrusted || keyOf(event) !== " ") return;
		if (spaced && presses(" ", event)) did(event, "key");
		spaced = false;
	});
	return (secret) => {
		hand = secret;
	};
}
