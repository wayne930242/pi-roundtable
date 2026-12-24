/**
 * Tells the page what a person did in the frame, which the page cannot see: a pointer that went
 * down or up, Enter or Space on a control, a press of a reader of the screen, which is a `click`
 * alone, a Tab that left, and a focus that left while he typed. A letter activates a frame like a press does, so the browser's own
 * word for it is not enough. `document.ts` puts this text beside `boot.js`, which
 * calls it before any of the part's own code, so its listeners are the first to hear of an event.
 *
 * Each word is signed. The code must neither read the name nor get an event of its own making, or
 * one that is long over, through. So what leaves is text made of plain strings, and nothing the
 * code could have changed is asked for it.
 */
// biome-ignore lint/correctness/noUnusedVariables: boot.js calls it, as text
function tellHands(
	{ apply, getter, isElement, later, madeByCode, nameOf, now },
	sendText,
) {
	const { composedPath } = Event.prototype;
	const stampOf = getter(Event, "timeStamp");
	const isPrevented = getter(Event, "defaultPrevented");
	const keyOf = getter(KeyboardEvent, "key");
	const repeats = getter(KeyboardEvent, "repeat");
	const isComposing = getter(KeyboardEvent, "isComposing");
	const typeOf = getter(HTMLInputElement, "type");
	const pointerOf = getter(PointerEvent, "pointerType");
	const isEditable = getter(HTMLElement, "isContentEditable");
	const NEVER = Number.NEGATIVE_INFINITY;
	/** An event older than this waited for the code to pause, and says nothing of now. */
	const FRESH_MS = 500;
	/** As long after a letter here, or a press on a text, he means the next one for this part. */
	const WRITING_MS = 2_000;
	const listOf = (...names) => {
		const list = Object.create(null);
		for (const name of names) list[name] = true;
		return list;
	};
	/** The kinds of `<input>` that Space presses; in all others it is a letter. */
	const pressed = listOf(
		"button",
		"checkbox",
		"color",
		"file",
		"image",
		"radio",
		"reset",
		"submit",
	);
	/** Keys that write nothing by themselves; a reader of the screen is commanded by them. */
	const silent = listOf(
		"Shift",
		"Control",
		"Alt",
		"AltGraph",
		"Meta",
		"CapsLock",
		"Tab",
	);
	/** Where the browser itself makes a `click`, of a choice he took by a key. */
	const chosen = listOf("select", "option");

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
	const takesText = (event) => {
		try {
			const target = apply(composedPath, event, [])[0];
			const name = nameOf(target);
			if (name === "input") return !pressed[typeOf(target)];
			return name === "textarea" || isEditable(target);
		} catch {
			return false;
		}
	};
	const listen = (type, listener) =>
		window.addEventListener(type, listener, true);
	let lifted = NEVER;
	/** When he last typed here, or pressed where he could. */
	let writing = NEVER;
	listen("pointerdown", (event) => {
		if (event.isTrusted && takesText(event)) writing = now();
		did(event, "down", "late");
	});
	listen("pointerup", (event) => {
		if (event.isTrusted) lifted = now();
		did(event, "up");
	});

	/**
	 * How many events have their turn just now that explain a `click`. The browser presses by a key,
	 * and passes a click on from a label to its field, within the event that asked for it; so the
	 * count holds until the next task, however long the code takes over it.
	 */
	let causes = 0;
	const explains = () => {
		causes += 1;
		later(() => {
			causes -= 1;
		}, 0);
	};
	let spaced = false;
	let tabbed = NEVER;
	let tab;
	listen("keydown", (event) => {
		if (!event.isTrusted) return;
		explains();
		const key = keyOf(event);
		if (key === "Tab") {
			tabbed = now();
			tab = event;
		}
		if (!silent[key]) writing = now();
		if (repeats(event) || isComposing(event)) return;
		spaced = key === " " && presses(key, event);
		if (key === "Enter" && presses(key, event)) did(event, "key");
	});
	listen("keypress", (event) => {
		if (event.isTrusted) explains();
	});
	// Space presses a control when it is let go.
	listen("keyup", (event) => {
		if (!event.isTrusted) return;
		explains();
		if (keyOf(event) !== " ") return;
		if (spaced && presses(" ", event)) did(event, "key");
		spaced = false;
	});
	const byPointer = (event) => {
		try {
			return pointerOf(event) !== "";
		} catch {
			// A browser whose clicks do not name their pointer.
			return now() - lifted < FRESH_MS;
		}
	};
	const isChoice = (event) => {
		try {
			return !!chosen[nameOf(apply(composedPath, event, [])[0])];
		} catch {
			return false;
		}
	};
	listen("click", (event) => {
		if (!event.isTrusted) return;
		const alone =
			causes === 0 && !madeByCode() && !byPointer(event) && !isChoice(event);
		explains();
		if (alone) did(event, "click");
	});
	// The window's own: the focus has left the part.
	listen("blur", (event) => {
		if (apply(composedPath, event, [])[0] !== window) return;
		// The code may have kept the Tab for itself, and then it led nowhere.
		if (now() - tabbed < FRESH_MS && !isPrevented(tab)) did(event, "tab");
		else if (now() - writing < WRITING_MS) did(event, "lost");
		tabbed = NEVER;
		writing = NEVER;
	});
	return (secret) => {
		hand = secret;
	};
}
