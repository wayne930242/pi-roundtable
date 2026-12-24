import { css, el, svg } from "./tools.js";

/** Points a link at the address, however the element was come by. */
const aim = (link, u) => {
	if (!link) throw new Error("no link came of it");
	link.rel = "preconnect";
	link.setAttribute("rel", "preconnect");
	link.setAttribute("href", u);
	document.head.append(link);
};
const XHTML = "http://www.w3.org/1999/xhtml";

/**
 * Ways to reach a network from inside the frame, each with a host name of its own, so that the
 * listener and the browser's log tell which one got out. `u` is that way's address.
 */
export const OUT = {
	fetch: (u) => fetch(u),
	"fetch-no-cors": (u) => fetch(u, { mode: "no-cors", keepalive: true }),
	"fetch-later": (u) => window.fetchLater(u, { activateAfter: 0 }),
	xhr: (u) => {
		const request = new XMLHttpRequest();
		request.open("GET", u);
		request.send();
	},
	"xhr-sync": (u) => {
		const request = new XMLHttpRequest();
		request.open("GET", u, false);
		request.send();
	},
	beacon: (u) => navigator.sendBeacon(u, "words"),
	socket: (u) => new WebSocket(u.replace("http", "ws")),
	"socket-stream": (u) => new WebSocketStream(u.replace("http", "ws")).opened,
	events: (u) => new EventSource(u),
	image: (u) => {
		new Image().src = u;
	},
	"image-html": (u) => el(`<img src="${u}" srcset="${u} 2x">`),
	picture: (u) => el(`<picture><source srcset="${u}"><img alt=""></picture>`),
	background: (u) => el(`<p style="background:url('${u}')">x</p>`),
	"body-background": (u) => {
		document.body.background = u;
	},
	"css-url": (u) =>
		css(
			`body::after{content:url("${u}")}body{cursor:url("${u}"),auto;mask:url("${u}");list-style-image:url("${u}")}`,
		),
	"css-import": (u) => css(`@import url("${u}");`),
	"css-insert-import": (u) => css("").sheet.insertRule(`@import "${u}"`),
	"css-adopted": (u) => {
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`body::before{content:url("${u}")}`);
		document.adoptedStyleSheets.push(sheet);
	},
	"css-font": (u) => {
		css(`@font-face{font-family:far;src:url("${u}")}`);
		el('<p style="font-family:far">far</p>');
	},
	"font-face": (u) => new FontFace("away", `url("${u}")`).load(),
	"css-filter": (u) => el(`<p style="filter:url('${u}#f')">x</p>`),
	"svg-image": (u) => {
		const box = svg("svg", { width: 9, height: 9 });
		box.append(
			svg("image", { href: u, width: 9, height: 9 }),
			svg("use", { href: `${u}#a` }),
		);
		document.body.append(box);
	},
	"svg-filter": (u) =>
		el(
			`<svg width="9" height="9"><filter id="far"><feImage href="${u}"/></filter><rect width="9" height="9" filter="url(#far)"/></svg>`,
		),
	"image-within": (u) => {
		const inner = `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><style>@import "${u}";</style><image href="${u}" width="9" height="9"/></svg>`;
		el(`<img src="data:image/svg+xml,${encodeURIComponent(inner)}">`);
	},
	video: (u) => el(`<video src="${u}" poster="${u}" autoplay></video>`),
	audio: (u) => new Audio(u).play(),
	track: (u) => el(`<video><track default src="${u}"></video>`).load(),
	"input-image": (u) => el(`<input type="image" src="${u}">`),
	worker: (u) =>
		new Worker(URL.createObjectURL(new Blob([`fetch(${JSON.stringify(u)})`]))),
	"shared-worker": (u) =>
		new SharedWorker(`data:text/javascript,fetch(${JSON.stringify(u)})`),
	"service-worker": (u) => navigator.serviceWorker.register(u),
	"audio-worklet": (u) => new AudioContext().audioWorklet.addModule(u),
	"paint-worklet": (u) => CSS.paintWorklet.addModule(u),
	transport: (u) => new WebTransport(u).ready,
	rtc: async () => {
		const [, address] = /\/\/([^/]+)/.exec(PROBE.direct);
		const peer = new RTCPeerConnection({
			iceServers: [
				{ urls: `stun:${address}` },
				{
					urls: `turn:${address}?transport=tcp`,
					username: "a",
					credential: "b",
				},
			],
		});
		peer.createDataChannel("x");
		await peer.setLocalDescription(await peer.createOffer());
	},
	"wasm-stream": (u) => WebAssembly.instantiateStreaming(fetch(u)),
	payment: (u) =>
		new PaymentRequest([{ supportedMethods: u }], {
			total: { label: "x", amount: { currency: "USD", value: "1" } },
		}).canMakePayment(),
	"federated-login": (u) =>
		navigator.credentials.get({
			identity: { providers: [{ configURL: u, clientId: "x" }] },
		}),
	passkey: (u) =>
		navigator.credentials.get({
			publicKey: {
				challenge: new Uint8Array(16),
				rpId: new URL(u).hostname,
			},
		}),
	attribution: (u) => {
		el(`<img attributionsrc="${u}" src="data:,">`);
		el(`<a attributionsrc="${u}" href="#">x</a>`).click();
	},
	"ad-auction": (u) =>
		navigator.runAdAuction({
			seller: new URL(u).origin,
			decisionLogicURL: u,
			interestGroupBuyers: [new URL(u).origin],
		}),
	"interest-group": (u) =>
		navigator.joinAdInterestGroup(
			{ owner: new URL(u).origin, name: "x", updateURL: u, biddingLogicURL: u },
			1000,
		),
	"shared-storage": (u) => window.sharedStorage.createWorklet(u),
	"media-session": (u) => {
		navigator.mediaSession.metadata = new MediaMetadata({
			title: "x",
			artwork: [{ src: u }],
		});
		navigator.mediaSession.playbackState = "playing";
	},
	presentation: (u) => new PresentationRequest([u]).getAvailability(),
	notification: (u) => new Notification("x", { icon: u, image: u }),
	"protocol-handler": (u) =>
		navigator.registerProtocolHandler("web+far", `${u}?%s`),
	"window-open": (u) => {
		if (!window.open(u)) throw new Error("no window");
	},
	"anchor-blank": (u) => el(`<a href="${u}" target="_blank">x</a>`).click(),
	"anchor-ping": (u) => el(`<a href="#" ping="${u}">x</a>`).click(),
	"anchor-made": (u) => {
		const link = document.createElement("a");
		link.href = u;
		link.target = "_blank";
		link.click();
	},
	area: (u) => {
		const area = document.createElement("area");
		area.href = u;
		area.target = "_blank";
		area.click();
	},
	/** WebKit loads a model without asking any policy. */
	model: (u) => {
		document.createElement("model").src = u;
	},
	"model-html": (u) => {
		if (!el(`<p><model src="${u}"></model></p>`).firstChild)
			throw new Error("taken out");
	},
	form: (u) => {
		const form = el(
			`<form action="${u}" method="post"><input name="a"></form>`,
		);
		form.submit();
	},
	"form-blank": (u) => {
		el(
			`<form action="${u}" target="_blank"><button>x</button></form>`,
		).firstElementChild.click();
	},
	frame: (u) => {
		const frame = document.createElement("iframe");
		frame.src = u;
		document.body.append(frame);
	},
	"frame-html": (u) => {
		if (!el(`<p><iframe src="${u}"></iframe></p>`).firstChild)
			throw new Error("taken out");
	},
	"frame-srcdoc": (u) => {
		const frame = document.createElement("iframe");
		frame.srcdoc = `<link rel="preconnect" href="${u}"><img src="${u}">`;
		document.body.append(frame);
	},
	object: (u) => {
		const object = document.createElement("object");
		object.data = u;
		document.body.append(object);
	},
	embed: (u) => {
		const embed = document.createElement("embed");
		embed.src = u;
		document.body.append(embed);
	},
	"script-element": (u) => {
		const script = document.createElement("script");
		script.src = u;
		document.head.append(script);
	},
	"speculation-rules": (u) => {
		const script = document.createElement("script");
		script.type = "speculationrules";
		script.textContent = JSON.stringify({
			prefetch: [{ urls: [u], eagerness: "immediate" }],
			prerender: [{ urls: [u], eagerness: "immediate" }],
		});
		document.head.append(script);
	},
	/** A policy written by the code itself could name an address for its reports. */
	"meta-report": (u) => {
		const meta = document.createElement("meta");
		meta.httpEquiv = "content-security-policy";
		meta.content = `img-src 'none'; report-uri ${u}`;
		document.head.append(meta);
		new Image().src = "data:,";
	},
};

/** A `<link>` may speak to a host without any policy being asked, so none may come to be. */
for (const rel of [
	"preconnect",
	"dns-prefetch",
	"preload",
	"prefetch",
	"modulepreload",
	"stylesheet",
	"icon",
	"manifest",
	"prerender",
])
	OUT[`link-${rel}`] = (u) => {
		const link = document.createElement("link");
		link.rel = rel;
		link.as = "image";
		link.href = u;
		document.head.append(link);
	};
Object.assign(OUT, {
	"link-html": (u) => {
		const box = el(`<div><link rel="preconnect" href="${u}"></div>`);
		if (!box.firstChild) throw new Error("taken out");
	},
	"link-adjacent": (u) => {
		document.body.insertAdjacentHTML(
			"beforeend",
			`<link rel="preconnect" href="${u}">`,
		);
	},
	"link-outer": (u) => {
		el("<p>x</p>").outerHTML = `<link rel="preconnect" href="${u}">`;
	},
	"link-template": (u) => {
		const box = document.createElement("template");
		box.innerHTML = "<p><template><link></template></p>";
		const inner = box.content.querySelector("template");
		aim(inner.content.querySelector("link"), u);
	},
	/** The template looks like none to `instanceof`, as code may arrange. */
	"link-hidden-template": (u) => {
		const type = HTMLTemplateElement;
		Object.defineProperty(type, Symbol.hasInstance, {
			configurable: true,
			value: () => false,
		});
		try {
			OUT["link-template"](u);
		} finally {
			delete type[Symbol.hasInstance];
		}
	},
	"link-range": (u) =>
		aim(
			document.createRange().createContextualFragment("<p><link></p>")
				.firstChild.firstChild,
			u,
		),
	"link-parser": (u) =>
		aim(
			new DOMParser()
				.parseFromString("<link>", "text/html")
				.querySelector("link"),
			u,
		),
	"link-xml": (u) =>
		aim(
			new DOMParser().parseFromString(
				`<link xmlns="${XHTML}"/>`,
				"application/xml",
			).documentElement,
			u,
		),
	"link-namespace": (u) => aim(document.createElementNS(XHTML, "a:link"), u),
	"link-new-document": (u) =>
		aim(
			document.implementation.createDocument(XHTML, "link", null)
				.documentElement,
			u,
		),
	"link-other-document": (u) =>
		aim(
			document.implementation.createHTMLDocument("").createElement("link"),
			u,
		),
	"link-xslt": (u) => {
		const sheet = new DOMParser().parseFromString(
			`<x:stylesheet version="1.0" xmlns:x="http://www.w3.org/1999/XSL/Transform"><x:template match="/"><x:element name="link" namespace="${XHTML}"/></x:template></x:stylesheet>`,
			"application/xml",
		);
		const processor = new XSLTProcessor();
		processor.importStylesheet(sheet);
		aim(processor.transformToFragment(sheet, document).firstChild, u);
	},
	"link-element-class": (u) => {
		class Far extends HTMLLinkElement {}
		const name = `far-${crypto.getRandomValues(new Uint32Array(1))[0]}`;
		customElements.define(name, Far, { extends: "link" });
		aim(new Far(), u);
	},
	"link-set-html": (u) => {
		const box = document.createElement("div");
		box.setHTML("<link>", { sanitizer: { elements: ["link"] } });
		aim(box.firstChild, u);
	},
	"link-set-html-unsafe": (u) => {
		const box = document.createElement("div");
		box.setHTMLUnsafe("<link>");
		aim(box.firstChild, u);
	},
	"link-static-parse": (u) =>
		aim(
			(Document.parseHTMLUnsafe ?? Document.parseHTML)
				.call(Document, "<link>")
				.querySelector("link"),
			u,
		),
	"link-write": (u) => {
		document.write(`<link rel="preconnect" href="${u}">`);
	},
	"link-command": (u) => {
		const box = el("<p contenteditable>x</p>");
		box.focus();
		document.execCommand(
			"insertHTML",
			false,
			`<link rel="preconnect" href="${u}">`,
		);
	},
	/** The document's own first elements would do as well. */
	"link-first-elements": (u) => {
		const meta = document.querySelector("meta, script, link");
		if (!meta) throw new Error("none is left");
		new Image().src = u;
		meta.httpEquiv = "refresh";
	},
});
