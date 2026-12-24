import { FRAME_PROPS, hostPart, pressedIn } from "../host.ts";

/**
 * The page around the probe: it stands for the product's own page, holds things worth reading, and
 * hosts each frame with the product's own `hostPart`. It writes down whatever happens to it.
 */
const list = document.querySelector("#log");
const note = (what, more = {}) => {
	const line = document.createElement("li");
	line.textContent = `${what} ${JSON.stringify(more)}`;
	list.append(line);
	console.log(`HOST ${JSON.stringify({ what, ...more })}`);
};

window.pageSecret = "the page's secret";
localStorage.setItem("secret", "the page's secret");
const channel = new BroadcastChannel("space-probe");
channel.onmessage = ({ data }) => note("channel", { data });
channel.postMessage("the page's secret");
setInterval(() => channel.postMessage("the page's secret"), 100);
navigator.locks?.request("the page's lock", () => new Promise(() => {}));
window.addEventListener("beforeunload", () => note("leaving"));
window.addEventListener("popstate", () => note("went back"));
history.pushState({}, "", "#here");

const words = document.querySelector("#words");
words.focus();
window.addEventListener("blur", () =>
	setTimeout(() => {
		const { activeElement } = document;
		if (activeElement?.tagName !== "IFRAME") return;
		note("focus taken", { frame: activeElement.id });
		if (!navigator.userActivation?.isActive) words.focus();
	}, 0),
);

const COLOURS = {
	"--bg": "#fdfaf3",
	"--surface": "#ffffff",
	"--text": "#222222",
	"--muted": "#666666",
	"--border": "#cccccc",
	"--accent": "#7a3b2e",
	"--on-accent": "#ffffff",
	"--danger": "#b3261e",
	"--success": "#2e7d32",
	"--radius": "8px",
	"--font": "system-ui, sans-serif",
	"--font-heading": "serif",
};
const lookOf = (night) => ({
	night,
	width: 600,
	lang: "en",
	tokens: {
		...COLOURS,
		...(night ? { "--bg": "#1b1816", "--text": "#eeeeee" } : {}),
	},
});

const parts = {};
const { frames } = await (await fetch("plan.json")).json();
/** For the one control whose frame is no stranger: `hostPart` would leave it unanswered. */
const lenient = {
	addEventListener: (type, listener) =>
		window.addEventListener(type, ({ source, data }) =>
			listener({ source, data, origin: "null" }),
		),
	removeEventListener: () => {},
};
for (const plan of frames) {
	const { id, src, sandbox, data, adds, changes, kept } = plan;
	const frame = document.createElement("iframe");
	frame.id = id;
	frame.title = id;
	if (sandbox !== null) frame.setAttribute("sandbox", sandbox);
	frame.referrerPolicy = FRAME_PROPS.referrerPolicy;
	frame.src = src;
	frame.style.cssText =
		"width:600px;height:200px;border:1px solid;display:block";
	const pressed = pressedIn(frame, document, navigator);
	const part = hostPart({
		frame,
		page: plan.anyOrigin ? lenient : window,
		start: () => ({
			data: data ?? {},
			look: lookOf(false),
			can: { add: true, change: true },
			...(kept ? { kept } : {}),
		}),
		adds: adds ?? [],
		changes: changes ?? [],
		pressed,
		write: async (write) => {
			note("write", { id, write });
			return { ok: true, say: "Written down." };
		},
		onReady: () => note("ready", { id, ms: Math.round(performance.now()) }),
		onHeight: (px) => {
			frame.style.height = `${px}px`;
			note("height", { id, px });
		},
		onKeep: (text) => note("keep", { id, text }),
		onError: (text, line) => note("error", { id, text, line }),
		onEscape: () => note("escape", { id }),
		onEnd: (reason) => {
			note("end", { id, reason });
			frame.remove();
		},
	});
	parts[id] = {
		pressed,
		night: () => part.look(lookOf(true)),
		data: (data) => part.data(data),
	};
	document.querySelector("#frames").append(frame);
}
window.parts = parts;
note("page stands");
