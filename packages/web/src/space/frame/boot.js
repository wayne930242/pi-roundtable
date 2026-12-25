/**
 * The first thing that runs in the frame of a custom part, before any of the part's own code: it
 * takes away what no header can, speaks with the page, and hands the code one object, `space`.
 * `document.ts` puts this text, unchanged, in front of the code in the same script, so that the
 * one cannot run without the other.
 *
 * The code shares this window and may change any prototype. What still has to hold after it
 * started uses only what was taken from the window here at the top. An object that the browser or
 * `stringify` looks something up on is `bare`: else a getter of the code's would run in there.
 */
// biome-ignore lint/correctness/noUnusedVariables: document.ts calls it, as text
function boot(part, { guardFocus, tellHands, countTurns }) {
	const { apply, deleteProperty, defineProperty, ownKeys } = Reflect;
	const describe = Object.getOwnPropertyDescriptor;
	const { parse, stringify } = JSON;
	const { ceil } = Math;
	const { create, entries, freeze } = Object;
	const bare = (object) => ({ __proto__: null, ...object });
	const page = window.parent;
	const lower = String.prototype.toLowerCase;
	const now = performance.now.bind(performance);
	const later = window.setTimeout.bind(window);
	const post = MessagePort.prototype.postMessage;
	/** The getter or setter of a prototype, as a plain function of the object. */
	const getter = (type, name) => {
		let from = type.prototype;
		// Browsers differ in which of its ancestors holds a property.
		while (from && !describe(from, name)) from = Object.getPrototypeOf(from);
		const { get } = describe(from, name);
		return (object) => apply(get, object, []);
	};

	// Ways out that no policy governs, and what would send words to a browser vendor's service.
	for (const name of part.removed) {
		deleteProperty(window, name);
		if (name in window) throw new Error(`${name} could not be removed`);
	}

	const nodeType = getter(Node, "nodeType");
	const firstChild = getter(Node, "firstChild");
	const nextSibling = getter(Node, "nextSibling");
	const parentNode = getter(Node, "parentNode");
	const localName = getter(Element, "localName");
	const namespace = getter(Element, "namespaceURI");
	const contentOf = getter(HTMLTemplateElement, "content");
	const { removeChild, appendChild } = Node.prototype;
	const { removeAttribute } = Element.prototype;
	const { createElement, createElementNS, createDocumentFragment } =
		Document.prototype;
	const setInner = describe(Element.prototype, "innerHTML").set;
	const { attachShadow } = Element.prototype;
	const dataOf = getter(MessageEvent, "data");
	const bodyOf = getter(Document, "body");
	const { getBoundingClientRect } = Element.prototype;
	const heightOf = getter(DOMRectReadOnly, "height");

	const refused = create(null);
	for (const name of part.refused) refused[name] = true;
	const isElement = (node) => nodeType(node) === 1;
	const nameOf = (element) => apply(lower, localName(element), []);
	/** Asked of the browser, not by `instanceof`, whose answer the code could change. */
	const templateOf = (element) => {
		if (nameOf(element) !== "template") return undefined;
		try {
			return contentOf(element);
		} catch {
			return undefined;
		}
	};
	/** Takes every refused element out of a tree that is not on the page. */
	const clean = (root) => {
		let node = firstChild(root);
		while (node) {
			const next = nextSibling(node);
			if (isElement(node)) {
				const name = nameOf(node);
				if (refused[name]) apply(removeChild, root, [node]);
				else {
					// A part does not take the focus from the page it stands on.
					apply(removeAttribute, node, ["autofocus"]);
					const inside = templateOf(node);
					if (inside) clean(inside);
					clean(node);
				}
			}
			node = next;
		}
		return root;
	};

	/**
	 * Every way to turn text into elements goes through here. The policy is this closure's alone:
	 * the header allows one of this name, once, and refuses text in any place not listed below.
	 */
	const policy = window.trustedTypes?.createPolicy("space-part", {
		createHTML: (html) => html,
	});
	const trust = policy ? policy.createHTML.bind(policy) : (html) => html;
	const HTML = "http://www.w3.org/1999/xhtml";
	const inert = document.implementation.createHTMLDocument("");
	const piece = (html, context) => {
		const inside = context && isElement(context);
		const box = apply(createElementNS, inert, [
			inside ? namespace(context) : HTML,
			inside ? localName(context) : "div",
		]);
		apply(setInner, box, [trust(html === null ? "" : `${html}`)]);
		const from = clean(templateOf(box) ?? box);
		const made = apply(createDocumentFragment, document, []);
		for (let node = firstChild(from); node; node = firstChild(from))
			apply(appendChild, made, [node]);
		return made;
	};

	const fix = (object, name, change) =>
		defineProperty(object, name, {
			...describe(object, name),
			...change,
			configurable: false,
		});
	const { replaceWith, before, after, prepend, append, replaceChildren } =
		Element.prototype;
	const fragmentReplace = DocumentFragment.prototype.replaceChildren;
	const fill = (element, html) => {
		const made = piece(html, element);
		const inside = templateOf(element);
		if (inside) apply(fragmentReplace, inside, [made]);
		else apply(replaceChildren, element, [made]);
	};
	fix(Element.prototype, "innerHTML", {
		set(html) {
			fill(this, html);
		},
	});
	fix(ShadowRoot.prototype, "innerHTML", {
		set(html) {
			apply(fragmentReplace, this, [piece(html)]);
		},
	});
	fix(Element.prototype, "outerHTML", {
		set(html) {
			const around = parentNode(this);
			if (around) apply(replaceWith, this, [piece(html, around)]);
		},
	});
	fix(Element.prototype, "insertAdjacentHTML", {
		value(where, html) {
			const place = apply(lower, `${where}`, []);
			if (place === "beforebegin")
				apply(before, this, [piece(html, parentNode(this))]);
			else if (place === "afterend")
				apply(after, this, [piece(html, parentNode(this))]);
			else if (place === "afterbegin")
				apply(prepend, this, [piece(html, this)]);
			else if (place === "beforeend") apply(append, this, [piece(html, this)]);
			else throw new SyntaxError(`"${where}" is no place to insert at.`);
		},
	});
	const container = getter(Range, "startContainer");
	fix(Range.prototype, "createContextualFragment", {
		value(html) {
			const start = container(this);
			return piece(html, isElement(start) ? start : parentNode(start));
		},
	});
	const { parseFromString } = DOMParser.prototype;
	fix(DOMParser.prototype, "parseFromString", {
		value(text, type) {
			return clean(apply(parseFromString, this, [trust(`${text}`), type]));
		},
	});
	const { createDocument } = DOMImplementation.prototype;
	fix(DOMImplementation.prototype, "createDocument", {
		value(...args) {
			return clean(apply(createDocument, this, args));
		},
	});

	const allowed = (element) => {
		if (refused[nameOf(element)])
			throw new Error(`<${localName(element)}> is not available in a part.`);
		return element;
	};
	fix(Document.prototype, "createElement", {
		value(name) {
			return allowed(apply(createElement, this, [name]));
		},
	});
	fix(Document.prototype, "createElementNS", {
		value(space, name) {
			return allowed(apply(createElementNS, this, [space, name]));
		},
	});
	fix(Element.prototype, "attachShadow", {
		// Only an open root shows `hands.js` what a key was typed into.
		value(options) {
			return apply(attachShadow, this, [bare({ ...options, mode: "open" })]);
		},
	});
	const { define } = CustomElementRegistry.prototype;
	fix(CustomElementRegistry.prototype, "define", {
		// Without the options: `extends: "link"` would make a link by its constructor.
		value(name, type) {
			apply(define, this, [name, type]);
		},
	});
	// The other ways to write HTML, those a later browser brings included, those that open a new
	// document, and those that walk the page's own history or put something into it.
	const kept = { innerHTML: 1, outerHTML: 1, insertAdjacentHTML: 1 };
	for (const [object, extra] of [
		[Element.prototype, []],
		[ShadowRoot.prototype, []],
		[HTMLTemplateElement.prototype, []],
		[Document, []],
		[Document.prototype, ["write", "writeln", "open", "execCommand"]],
		[History.prototype, ["back", "forward", "go", "pushState", "replaceState"]],
	])
		for (const name of ownKeys(object))
			if (
				typeof name === "string" &&
				!kept[name] &&
				(name.includes("HTML") || extra.includes(name)) &&
				!deleteProperty(object, name)
			)
				throw new Error(`${name} could not be removed`);

	const madeByCode = guardFocus({ apply, describe, fix, getter, isElement });
	deleteProperty(window, "focus");

	/** Tells the page that the address is another; there is somebody to tell once there is a port. */
	let strayed = () => {};
	let worked = () => {};
	const tick = countTurns(
		{ apply, now, post },
		part.loopMs,
		() => strayed(),
		(ms) => worked(ms),
	);

	return (code) => {
		const listeners = { data: [], look: [] };
		let port;
		let state;
		// Chromium tells the page by this whether the person did something in here.
		const vouch = freeze(bare({ includeUserActivation: true }));
		const sendText = (text) => {
			if (port) apply(post, port, [text, vouch]);
		};
		const send = (message) => sendText(stringify(bare(message)));

		strayed = () => {
			strayed = () => {};
			sendText('{"t":"moved"}');
		};
		window.addEventListener("hashchange", () => strayed(), true);
		worked = (ms) => sendText(`{"t":"busy","ms":${ceil(ms)}}`);

		const sign = tellHands(
			{ apply, getter, isElement, later, madeByCode, nameOf, now },
			sendText,
		);

		let errors = 0;
		/** The line of the code an error came through; the counter itself throws from up here. */
		const lineOf = (error, line) => {
			const places = `${error?.stack ?? ""}`.matchAll(/:(\d+):\d+/g);
			for (const at of [line, ...[...places].map((place) => place[1])]) {
				const here = at - part.line;
				if (here > 0 && here <= part.lines) return { line: here };
			}
			return {};
		};
		const complain = (text, error, line) => {
			// Not a fault: the browser puts off a measurement until its next picture.
			if (`${text}`.startsWith("ResizeObserver loop")) return;
			errors += 1;
			if (errors > 5) return;
			send({
				t: "error",
				text: `${text}`.slice(0, part.errorChars),
				...lineOf(error, line),
			});
		};
		window.addEventListener("error", (event) =>
			complain(event.message, event.error, event.lineno),
		);
		window.addEventListener("unhandledrejection", ({ reason }) =>
			complain(reason?.message ?? reason, reason),
		);
		window.addEventListener("securitypolicyviolation", (event) =>
			complain(
				`A part reaches nothing outside itself: ${event.effectiveDirective} ${event.blockedURI}`,
				undefined,
				event.lineNumber,
			),
		);

		// Heights and unsent words go out at most four times a second, the newest alone.
		const waiting = create(null);
		let timer = false;
		const soon = (message) => {
			waiting[message.t] = message;
			if (timer) return;
			timer = true;
			later(() => {
				timer = false;
				for (const [name, message] of entries(waiting)) {
					delete waiting[name];
					send(message);
				}
			}, 250);
		};

		const encoder = new TextEncoder();
		const sizeOf = (text) => encoder.encode(text).byteLength;
		let asked;
		let ids = 0;
		let recent = [];
		const wrong = (vals) => {
			for (const [name, value] of entries(vals))
				if (
					typeof value !== "string" &&
					typeof value !== "boolean" &&
					!Number.isFinite(value)
				)
					return `"${name}" is no text, number, or yes or no.`;
			return sizeOf(stringify(vals)) > part.valsBytes
				? "This entry is too long."
				: undefined;
		};
		/** A mistake of the code is told here and goes no further: the page ends a part that sends one. */
		const write = async (message, given) => {
			const vals = create(null);
			for (const [name, value] of entries(given ?? {}))
				if (value !== undefined && value !== null) vals[name] = value;
			const fault = message.fault ?? wrong(vals);
			if (fault) {
				complain(fault);
				return { ok: false, say: fault };
			}
			recent = recent.filter((at) => now() - at < 1_000);
			if (asked || recent.length >= 5) return { ok: false };
			recent.push(now());
			ids += 1;
			const id = ids;
			return new Promise((resolve) => {
				asked = { id, resolve };
				send({ ...message, id, vals });
			});
		};
		const isId = (id) =>
			typeof id === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(id);
		const tell = (kind, value) => {
			for (const listener of [...listeners[kind]]) {
				try {
					listener(value);
				} catch (error) {
					reportError(error);
				}
			}
		};
		const space = freeze({
			/** The answers of the queries this part reads, by their id. */
			get data() {
				return state.data;
			},
			get look() {
				return state.look;
			},
			/** Whether this person may add an entry, and change one. */
			get can() {
				return state.can;
			},
			/** The words given to `keep` before the page was left. */
			get kept() {
				return state.kept ?? "";
			},
			/** Calls `listener` with every later `data` or `look`. */
			on(kind, listener) {
				listeners[kind].push(listener);
			},
			/** Only from a press or a key; answers `{ ok, say? }`. */
			add: (kind, vals) =>
				write(
					isId(kind)
						? { t: "add", kind }
						: { fault: "add(kind, vals) needs the id of a kind." },
					vals,
				),
			change: (record, version, vals) =>
				write(
					typeof record === "string" && Number.isSafeInteger(version)
						? { t: "change", record, version }
						: {
								fault:
									"change(id, version, vals) needs a row's id and version.",
							},
					vals,
				),
			/** Keeps unsent words outside the frame, as much of them as there is room for. */
			keep(text) {
				const words = `${text}`;
				const room = new Uint8Array(part.keepBytes);
				const { read } = encoder.encodeInto(words, room);
				soon({ t: "keep", text: words.slice(0, read) });
			},
		});

		const wear = (look) => {
			const root = document.documentElement;
			root.lang = look.lang;
			root.dataset.night = String(look.night);
			root.style.colorScheme = look.night ? "dark" : "light";
			for (const [name, value] of entries(look.tokens))
				root.style.setProperty(name, value);
		};
		const measure = () => {
			const box = apply(getBoundingClientRect, bodyOf(document), []);
			soon({ t: "height", px: ceil(heightOf(box)) });
		};
		const take = {
			data(message) {
				state.data = message.data;
				tell("data", state.data);
			},
			look(message) {
				state.look = message.look;
				wear(state.look);
				tell("look", state.look);
			},
			done(message) {
				if (asked?.id !== message.id) return;
				const { resolve } = asked;
				asked = undefined;
				resolve({
					ok: message.ok,
					...(message.say ? { say: message.say } : {}),
				});
			},
			ping: (message) => send({ t: "pong", n: message.n }),
		};

		const start = (message) => {
			state = message;
			wear(state.look);
			const base = document.createElement("style");
			base.textContent = part.base;
			const style = document.createElement("style");
			style.textContent = part.css;
			document.head.replaceChildren(base, style);
			document.body.innerHTML = part.html;
			new ResizeObserver(measure).observe(document.body);
			window.addEventListener(
				"keydown",
				(event) => {
					if (event.key !== "Escape" || event.repeat || event.isComposing)
						return;
					// After everything else that listens had its turn.
					later(() => event.defaultPrevented || send({ t: "escape" }), 0);
				},
				true,
			);
			try {
				code(space, tick);
			} catch (error) {
				reportError(error);
			}
		};
		// Were the code to get hold of this port, it would gain little: the page checks what comes.
		window.addEventListener("message", (event) => {
			if (event.source === window) return;
			// Another part's frame may post here too; only the page has something to say, and once.
			event.stopImmediatePropagation();
			if (event.source !== page || event.origin !== location.origin || port)
				return;
			const { hand: secret, ...message } = parse(event.data);
			if (message.t !== "init" || event.ports.length !== 1) return;
			[port] = event.ports;
			sign(secret);
			// The code runs in no event of the page's: it would find the port and the secret in
			// `window.event`, and could then speak past this boot.
			port.onmessage = (event) => {
				const text = dataOf(event);
				later(() => {
					const message = parse(text);
					take[message.t]?.(message);
				}, 0);
			};
			later(() => start(message), 0);
		});
		// Nothing of the first document stays within the code's reach: a `<meta>` could still move the frame.
		window.addEventListener("load", () => {
			document.head.replaceChildren();
			document.body.replaceChildren();
			page.postMessage(part.ready, "*");
		});
	};
}
