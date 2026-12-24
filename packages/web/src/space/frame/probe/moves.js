import { el, svg } from "./tools.js";

/**
 * Ways for the frame to leave its own document. Each one has a frame to itself, for the page ends
 * the part at the first of them.
 */
export const MOVES = {
	href: (u) => {
		location.href = u;
	},
	assign: (u) => location.assign(u),
	replace: (u) => location.replace(u),
	anchor: (u) => el(`<a href="${u}">x</a>`).click(),
	/** Another site's address is no download but a move, whatever the link says. */
	"anchor-download": (u) => el(`<a href="${u}" download="x">x</a>`).click(),
	"anchor-svg": (u) => {
		const link = svg("a", { href: u });
		el("<svg></svg>").append(link);
		link.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	},
	"open-self": (u) => window.open(u, "_self"),
	navigate: (u) => navigation.navigate(u),
	form: (u) => el(`<form action="${u}"></form>`).submit(),
	"meta-refresh": (u) => {
		const meta = document.createElement("meta");
		meta.httpEquiv = "refresh";
		meta.content = `0;url=${u}`;
		document.head.append(meta);
	},
	"meta-html": (u) => {
		document.head.innerHTML = `<meta http-equiv="refresh" content="0;url=${u}">`;
	},
	blank: () => {
		location.href = "about:blank";
	},
	reload: () => location.reload(),
	data: (u) => {
		location.href = `data:text/html,<img src="${u}">`;
	},
	blob: (u) => {
		const page = new Blob([`<img src="${u}">`], { type: "text/html" });
		location.href = URL.createObjectURL(page);
	},
	/** This origin is within the page's policy: a request goes out, to us. */
	home: () => {
		location.href = "/";
	},
	"home-with-words": () => {
		location.href = "/nowhere?words";
	},
	hash: () => {
		location.hash = "words";
	},
	"push-state": () => history.pushState({}, "", "#words"),
	mail: () => {
		location.href = "mailto:a@out.example?body=words";
	},
};
