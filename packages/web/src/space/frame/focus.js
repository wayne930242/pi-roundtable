/**
 * A part takes the focus only while the person is in it: else words typed beside it would land
 * there. A header says the same, but only the newest browsers know it. `document.ts` puts this
 * text beside `boot.js`, which calls it before any of the part's own code.
 *
 * Answers with what tells whether the code itself is making an event just now: a press it makes on
 * a label becomes another on the field, and not every browser need say that no person made that one.
 */
// biome-ignore lint/correctness/noUnusedVariables: boot.js calls it, as text
function guardFocus({ apply, describe, fix, getter, isElement }) {
	const hasFocus = Document.prototype.hasFocus.bind(document);
	const { checkValidity } = HTMLFormElement.prototype;
	const { closest, querySelectorAll, removeAttribute, setAttribute } =
		Element.prototype;
	/** Leaves a method as it is while the person is here, and does `instead` while not. */
	const onlyInside = (type, name, instead = () => undefined) => {
		const object = window[type]?.prototype;
		const method = object && describe(object, name)?.value;
		if (!method) return;
		fix(object, name, {
			value(...args) {
				return hasFocus() ? apply(method, this, args) : instead(this);
			},
		});
	};
	for (const type of ["HTMLElement", "SVGElement", "MathMLElement"])
		onlyInside(type, "focus");
	for (const type of ["HTMLInputElement", "HTMLTextAreaElement"])
		onlyInside(type, "select");
	const open = (dialog) => apply(setAttribute, dialog, ["open", ""]);
	onlyInside("HTMLDialogElement", "show", open);
	onlyInside("HTMLDialogElement", "showModal", open);
	onlyInside("HTMLFormElement", "requestSubmit");
	onlyInside("HTMLFormElement", "reportValidity", (form) =>
		apply(checkValidity, form, []),
	);
	for (const type of [
		"HTMLInputElement",
		"HTMLSelectElement",
		"HTMLTextAreaElement",
		"ElementInternals",
	]) {
		const check = window[type]?.prototype.checkValidity;
		onlyInside(type, "reportValidity", (field) => apply(check, field, []));
	}
	// A press that nobody made, on what hands the focus on. The event itself may not be cancelable.
	const HANDS_ON = "label,[popovertarget],[commandfor]";
	const typeOf = getter(Event, "type");
	const handsOn = (target) => {
		try {
			return isElement(target) && !!apply(closest, target, [HANDS_ON]);
		} catch {
			return false;
		}
	};
	let making = 0;
	const make = (method, target, args) => {
		making += 1;
		try {
			return apply(method, target, args);
		} finally {
			making -= 1;
		}
	};
	const { click } = HTMLElement.prototype;
	fix(HTMLElement.prototype, "click", {
		value() {
			if (hasFocus() || !handsOn(this)) make(click, this, []);
		},
	});
	const { dispatchEvent } = EventTarget.prototype;
	fix(EventTarget.prototype, "dispatchEvent", {
		value(event) {
			if (!hasFocus() && handsOn(this) && typeOf(event) === "click")
				return true;
			return make(dispatchEvent, this, [event]);
		},
	});
	const lengthOf = getter(NodeList, "length");
	const autofocus = ["autofocus"];
	for (const name of ["showPopover", "togglePopover"]) {
		const method = HTMLElement.prototype[name];
		if (method)
			fix(HTMLElement.prototype, name, {
				value(...args) {
					if (!hasFocus()) {
						apply(removeAttribute, this, autofocus);
						// By number: the code may have changed how a list is walked.
						const inside = apply(querySelectorAll, this, ["[autofocus]"]);
						for (let n = 0; n < lengthOf(inside); n += 1)
							apply(removeAttribute, inside[n], autofocus);
					}
					return apply(method, this, args);
				},
			});
	}
	return () => making > 0;
}
