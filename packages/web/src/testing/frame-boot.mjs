import { frameDocument } from "../space/frame/document.ts";

/** What the browser looks up on the options of a shadow root, on the prototype as well. */
export const ROOT_OPTIONS = [
	"mode",
	"delegatesFocus",
	"slotAssignment",
	"clonable",
	"serializable",
	"customElementRegistry",
	"referenceTarget",
];
/**
 * The whole script of a part's document, the boot and the code, in a made-up browser: only what the
 * boot asks of one, with each property where a browser has it, on a prototype the code can reach.
 * `Number` is one of the window's names, as there; `Object`, `Array` and `JSON` are the test's own,
 * so whoever changes them in the code of a part has to put them back.
 */
export function bootWorld(code) {
	const state = {
		at: 1_000,
		focused: true,
		/** What the page got on the port. */
		said: [],
		opened: [],
	};
	const listeners = [];
	/** Gives an event to the listeners of the window, as the browser does. */
	const fire = (type, { is = Event, ...more } = {}) => {
		const event = new is(type, {
			isTrusted: true,
			timeStamp: state.at,
			on: button,
			...more,
		});
		for (const [name, listener] of listeners)
			if (name === type) listener(event);
		return event;
	};
	/** Puts read-only properties on a prototype, as a browser's interfaces have them. */
	const properties = (type, names) => {
		for (const name of names)
			Object.defineProperty(type.prototype, name, {
				configurable: true,
				get() {
					if (!(this instanceof type)) throw new TypeError("Illegal call");
					return this.own[name];
				},
			});
	};

	class EventTarget {
		dispatchEvent(event) {
			fire("click", { is: PointerEvent, isTrusted: false, on: this });
			if (event.type === "click") this.passOn();
			return true;
		}
		/** A press on a label becomes one of the browser's own on its field, whoever made it. */
		passOn() {
			const { control } = this.own;
			if (control)
				fire("click", { is: PointerEvent, pointerType: "", on: control });
		}
	}
	class Node extends EventTarget {
		constructor(own = {}) {
			super();
			this.own = own;
		}
		removeChild() {}
		appendChild() {}
	}
	properties(Node, ["nodeType", "firstChild", "nextSibling", "parentNode"]);
	class Element extends Node {
		constructor(localName = "div", own = {}) {
			super({ nodeType: 1, localName, ...own });
			this.dataset = {};
			this.style = { setProperty() {} };
			this.removed = [];
		}
		get innerHTML() {
			return "";
		}
		set innerHTML(_html) {}
		get outerHTML() {
			return "";
		}
		set outerHTML(_html) {}
		insertAdjacentHTML() {}
		replaceWith() {}
		before() {}
		after() {}
		prepend() {}
		append() {}
		replaceChildren() {}
		closest() {
			return this.own.control ? this : null;
		}
		querySelectorAll() {
			return new NodeList(this.own.inside ?? []);
		}
		removeAttribute(name) {
			this.removed.push(name);
		}
		setAttribute() {}
		attachShadow(options) {
			for (const name of ROOT_OPTIONS) void options[name];
			state.opened.push(options);
		}
		getBoundingClientRect() {
			return new DOMRectReadOnly(this.own.height ?? 0);
		}
	}
	properties(Element, ["localName", "namespaceURI"]);
	class NodeList {
		constructor(nodes) {
			Object.assign(this, nodes);
			this.own = { length: nodes.length };
		}
		*[Symbol.iterator]() {
			for (let n = 0; n < this.own.length; n += 1) yield this[n];
		}
	}
	properties(NodeList, ["length"]);
	class DOMRectReadOnly {
		constructor(height) {
			this.own = { height };
		}
	}
	properties(DOMRectReadOnly, ["height"]);
	class HTMLElement extends Element {
		click() {
			fire("click", { is: PointerEvent, isTrusted: false, on: this });
			this.passOn();
		}
		focus() {}
		showPopover() {}
	}
	properties(HTMLElement, ["isContentEditable"]);
	class HTMLTemplateElement extends HTMLElement {}
	properties(HTMLTemplateElement, ["content"]);
	class HTMLInputElement extends HTMLElement {
		select() {}
	}
	properties(HTMLInputElement, ["type"]);
	class HTMLFormElement extends HTMLElement {
		checkValidity() {}
	}
	class DocumentFragment extends Node {
		replaceChildren() {}
	}
	class ShadowRoot extends DocumentFragment {
		get innerHTML() {
			return "";
		}
		set innerHTML(_html) {}
	}
	class Document extends Node {
		hasFocus() {
			return state.focused;
		}
		createElement(name) {
			return new HTMLElement(name);
		}
		createElementNS(_space, name) {
			return new HTMLElement(name);
		}
		createDocumentFragment() {
			return new DocumentFragment();
		}
	}
	properties(Document, ["body", "head", "documentElement"]);
	class DOMImplementation {
		createHTMLDocument() {
			return new Document();
		}
		createDocument() {}
	}
	class Range {
		createContextualFragment() {}
	}
	properties(Range, ["startContainer"]);
	class DOMParser {
		parseFromString() {}
	}
	class CustomElementRegistry {
		define() {}
	}
	class History {}
	class Event {
		constructor(type, { isTrusted = false, ...own } = {}) {
			this.own = { type, ...own };
			// The browser's own word: on the event itself, and nobody can change it there.
			Object.defineProperty(this, "isTrusted", { value: isTrusted });
		}
		composedPath() {
			return [this.own.on];
		}
		stopImmediatePropagation() {}
	}
	properties(Event, ["type", "timeStamp", "defaultPrevented"]);
	class KeyboardEvent extends Event {}
	properties(KeyboardEvent, ["key", "repeat", "isComposing"]);
	class PointerEvent extends Event {}
	properties(PointerEvent, ["pointerType"]);
	class MessageEvent extends Event {}
	properties(MessageEvent, ["data", "source", "origin", "ports"]);
	class MessagePort {
		/** Looks every option up, on the prototype as well, before anything is sent. */
		postMessage(text, options) {
			void options?.transfer;
			state.said.push([text, !!options?.includeUserActivation]);
		}
	}
	class MessageChannel {}
	for (const name of ["port1", "port2"])
		Object.defineProperty(MessageChannel.prototype, name, {
			configurable: true,
			get() {
				this[`$${name}`] ??= new MessagePort();
				return this[`$${name}`];
			},
		});
	class ResizeObserver {
		constructor(measure) {
			state.measure = measure;
		}
		observe() {}
	}

	const button = new HTMLElement("button");
	const document = new Document({
		body: new HTMLElement("body", { height: 200 }),
		head: new HTMLElement("head"),
		documentElement: new HTMLElement("html"),
	});
	document.implementation = new DOMImplementation();
	const page = { postMessage() {} };
	const location = { href: "about:part", origin: "https://page.example" };
	const names = {
		...{ CustomElementRegistry, DocumentFragment, Document, DOMImplementation },
		...{ DOMParser, DOMRectReadOnly, Element, Event, EventTarget, History },
		...{ HTMLElement, HTMLFormElement, HTMLInputElement, HTMLTemplateElement },
		...{ KeyboardEvent, MessageChannel, MessageEvent, MessagePort, Node },
		...{ NodeList, PointerEvent, Range, ResizeObserver, ShadowRoot },
		...{ document, location, Number, performance: { now: () => state.at } },
	};
	const window = {
		...names,
		parent: page,
		focus() {},
		setTimeout,
		queueMicrotask,
		addEventListener: (type, listener) => listeners.push([type, listener]),
	};
	const [, script] =
		/<script>(.*)<\/script>$/s.exec(frameDocument(code).body) ?? [];
	new Function("window", ...Object.keys(names), script)(
		window,
		...Object.values(names),
	);
	const port = new MessagePort();
	const hand = "0".repeat(36);
	/** What was said since the last time, without the word for the browser's vouching. */
	const said = () => state.said.splice(0).map(([text]) => JSON.parse(text));
	return {
		...{ state, fire, window, document, location, port, said },
		...{ HTMLElement, HTMLInputElement, KeyboardEvent, PointerEvent },
		button,
		/** The page's first word, and the turns in which the code begins. */
		async start() {
			fire("message", {
				is: MessageEvent,
				source: page,
				origin: location.origin,
				ports: [port],
				data: JSON.stringify({
					t: "init",
					data: {},
					look: { night: false, width: 390, lang: "en", tokens: {} },
					can: { add: true, change: true },
					hand,
				}),
			});
			await Bun.sleep(10);
		},
		/** What a person did, as the boot told it. */
		hands: () => said().flatMap(({ t, did }) => (t === "hand" ? [did] : [])),
		/** A word of the page's on the port. */
		async tell(message) {
			port.onmessage(
				new MessageEvent("message", {
					data: JSON.stringify({ __proto__: null, ...message }),
				}),
			);
			await Bun.sleep(10);
		},
	};
}
